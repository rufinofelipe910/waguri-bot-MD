import {
  prepareWAMessageMedia,
  proto,
  downloadContentFromMessage
} from "@whiskeysockets/baileys";
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import config from "../../config.js";

const execFileAsync = promisify(execFile);
const MAX_DURATION = 25; // segundos máximos (si el video dura más, se recorta)
const AUTHOR = "𝓡𝓮𝔂 𝓡𝓾𝓯𝓲𝓷𝓸 👑";

/* ─────────────── Parche del protobuf (sticker + audio) ─────────────── */

function patchProto(p) {
  const M = p?.Message;
  if (!M || M.__audioStickerPatched) return;

  if (M.StickerMessage) {
    const prevEncode = M.StickerMessage.encode;
    M.StickerMessage.encode = function (message, writer) {
      const audio = message?.audioMessage;
      if (audio && Object.prototype.hasOwnProperty.call(message, "audioMessage")) {
        delete message.audioMessage;
      }
      const w = prevEncode.call(this, message, writer);
      if (audio && M.AudioMessage) {
        message.audioMessage = audio;
        M.AudioMessage.encode(audio, w.uint32(210).fork()).ldelim();
      }
      return w;
    };

    if (typeof M.StickerMessage.fromObject === "function") {
      const prevFromObj = M.StickerMessage.fromObject;
      M.StickerMessage.fromObject = function (object) {
        const msg = prevFromObj.call(this, object);
        if (object?.audioMessage) {
          msg.audioMessage = M.AudioMessage?.fromObject
            ? M.AudioMessage.fromObject(object.audioMessage)
            : object.audioMessage;
        }
        return msg;
      };
    }
  }

  const prevMsgEncode = M.encode;
  M.encode = function (message, writer) {
    const asm = message?.audioStickerMessage;
    if (asm) {
      if (Object.prototype.hasOwnProperty.call(message, "stickerMessage")) delete message.stickerMessage;
      if (Object.prototype.hasOwnProperty.call(message, "audioStickerMessage")) delete message.audioStickerMessage;
    }
    const w = prevMsgEncode.call(this, message, writer);
    if (asm && M.FutureProofMessage) {
      message.audioStickerMessage = asm;
      M.FutureProofMessage.encode(asm, w.uint32(1074).fork()).ldelim();
    }
    return w;
  };

  if (typeof M.fromObject === "function") {
    const prevMsgFromObj = M.fromObject;
    M.fromObject = function (object) {
      const msg = prevMsgFromObj.call(this, object);
      if (object?.audioStickerMessage) {
        const inner = object.audioStickerMessage.message || object.audioStickerMessage;
        if (inner?.stickerMessage && object.audioStickerMessage.message?.stickerMessage?.audioMessage) {
          inner.stickerMessage.audioMessage = object.audioStickerMessage.message.stickerMessage.audioMessage;
        }
        msg.audioStickerMessage = { message: inner };
        delete msg.stickerMessage;
        if (inner) Object.setPrototypeOf(msg, inner);
      }
      return msg;
    };
  }

  M.__audioStickerPatched = true;
}

async function ensurePatched() {
  patchProto(proto);
  try {
    const mod = await import("@whiskeysockets/baileys");
    if (mod?.proto) patchProto(mod.proto);
    if (mod?.default?.proto) patchProto(mod.default.proto);
  } catch {}
}

/* ─────────────── Lectura del video ─────────────── */

function unwrap(raw) {
  let cur = raw;
  for (let i = 0; i < 6 && cur; i++) {
    const next =
      cur.ephemeralMessage?.message ||
      cur.viewOnceMessageV2?.message ||
      cur.viewOnceMessageV2Extension?.message ||
      cur.viewOnceMessage?.message ||
      cur.documentWithCaptionMessage?.message ||
      cur.editedMessage?.message;
    if (!next) break;
    cur = next;
  }
  return cur || {};
}

function getQuotedContent(content) {
  const ctx = Object.values(content).map(v => v?.contextInfo).find(Boolean);
  return ctx?.quotedMessage ? unwrap(ctx.quotedMessage) : null;
}

// Devuelve el videoMessage (del mensaje citado o del propio mensaje)
function findVideo(msg) {
  const own = unwrap(msg.message || {});
  if (own.videoMessage) return own.videoMessage;
  const quoted = getQuotedContent(own);
  return quoted?.videoMessage || null;
}

async function downloadVideo(videoNode) {
  const stream = await downloadContentFromMessage(videoNode, "video");
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const buf = Buffer.concat(chunks);
  if (!buf.length) throw new Error("No se pudo descargar el video.");
  return buf;
}

/* ─────────────── Exif del sticker ─────────────── */

function buildExif(packname, author) {
  const json = {
    "sticker-pack-id": "com.waguri.audiosticker",
    "sticker-pack-name": String(packname ?? ""),
    "sticker-pack-publisher": String(author ?? ""),
    emojis: ["🔊"]
  };
  const exifAttr = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00
  ]);
  const jsonBuff = Buffer.from(JSON.stringify(json), "utf-8");
  const exif = Buffer.concat([exifAttr, jsonBuff]);
  exif.writeUIntLE(jsonBuff.length, 14, 4);
  return exif;
}

function injectExifRiff(webp, exifData) {
  if (
    !Buffer.isBuffer(webp) || webp.length < 16 ||
    webp.toString("ascii", 0, 4) !== "RIFF" ||
    webp.toString("ascii", 8, 12) !== "WEBP"
  ) return webp;

  const chunks = [];
  let offset = 12;
  let hasVp8x = false;
  let isAnim = false;

  while (offset + 8 <= webp.length) {
    const id = webp.toString("ascii", offset, offset + 4);
    const size = webp.readUInt32LE(offset + 4);
    const padded = size + (size % 2);
    const end = Math.min(webp.length, offset + 8 + padded);
    const rawChunk = Buffer.from(webp.subarray(offset, end));
    if (id === "VP8X") hasVp8x = true;
    if (id === "ANIM" || id === "ANMF") isAnim = true;
    if (id !== "EXIF") chunks.push({ id, rawChunk });
    offset = end;
  }

  if (!hasVp8x) {
    const vp8x = Buffer.alloc(18);
    vp8x.write("VP8X", 0, 4, "ascii");
    vp8x.writeUInt32LE(10, 4);
    vp8x[8] = 0x18;
    vp8x.writeUIntLE(511, 12, 3);
    vp8x.writeUIntLE(511, 15, 3);
    chunks.unshift({ id: "VP8X", rawChunk: vp8x });
  } else {
    const entry = chunks.find(c => c.id === "VP8X");
    if (entry && entry.rawChunk.length >= 18) {
      entry.rawChunk[8] |= 0x08;
      if (isAnim) entry.rawChunk[8] |= 0x02;
    }
  }

  const pad = exifData.length % 2 === 1 ? Buffer.from([0x00]) : Buffer.alloc(0);
  const header = Buffer.alloc(8);
  header.write("EXIF", 0, 4, "ascii");
  header.writeUInt32LE(exifData.length, 4);
  chunks.push({ id: "EXIF", rawChunk: Buffer.concat([header, exifData, pad]) });

  const body = Buffer.concat(chunks.map(c => c.rawChunk));
  const riff = Buffer.alloc(12);
  riff.write("RIFF", 0, 4, "ascii");
  riff.writeUInt32LE(body.length + 4, 4);
  riff.write("WEBP", 8, 4, "ascii");
  return Buffer.concat([riff, body]);
}

async function addStickerExif(webp, packname, author) {
  const exifData = buildExif(packname, author);
  try {
    const mod = await import("node-webpmux");
    const WebpImage = mod.default?.Image || mod.Image || mod.default;
    if (WebpImage) {
      const img = new WebpImage();
      await img.load(webp);
      img.exif = exifData;
      return await img.save(null);
    }
  } catch {}
  return injectExifRiff(webp, exifData);
}

/* ─────────────── Conversión: video → sticker y video → audio ─────────────── */

async function videoToAnimatedWebp(inPath) {
  const outPath = path.join(os.tmpdir(), `as_out_${randomBytes(6).toString("hex")}.webp`);

  const encode = async (fps, qv) => {
    await execFileAsync("ffmpeg", [
      "-y", "-i", inPath,
      "-t", String(MAX_DURATION),
      "-vf", `fps=${fps},scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000,setsar=1`,
      "-c:v", "libwebp", "-lossless", "0", "-compression_level", "6",
      "-q:v", String(qv), "-loop", "0", "-preset", "picture", "-an", "-vsync", "0",
      outPath
    ]);
    return await fs.readFile(outPath);
  };

  try {
    let webp = null;
    // Baja calidad poco a poco hasta que el sticker pese menos de ~880 KB
    for (const [fps, qv] of [[10, 50], [8, 36], [6, 24], [5, 16]]) {
      webp = await encode(fps, qv);
      if (webp.length <= 880 * 1024) break;
    }
    return webp;
  } finally {
    await fs.unlink(outPath).catch(() => {});
  }
}

function parseFfmpegDuration(stderrText) {
  const matches = [...String(stderrText || "").matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
  if (!matches.length) return 0;
  const last = matches[matches.length - 1];
  const sec = Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]);
  return Number.isFinite(sec) ? sec : 0;
}

function generateWaveform(seed, length = 64) {
  const wf = Buffer.alloc(length);
  for (let i = 0; i < length; i++) {
    const b = seed && seed.length ? seed[(i * 19 + 7) % seed.length] : i * 11;
    wf[i] = 18 + (b % 76);
  }
  return wf;
}

async function videoToOggOpus(inPath) {
  const outPath = path.join(os.tmpdir(), `ptt_out_${randomBytes(6).toString("hex")}.ogg`);
  try {
    let stderr = "";
    try {
      const res = await execFileAsync("ffmpeg", [
        "-y", "-i", inPath,
        "-vn", "-map", "0:a:0",
        "-t", String(MAX_DURATION),
        "-af", "aresample=48000:async=1:first_pts=0",
        "-c:a", "libopus", "-b:a", "48k", "-vbr", "on",
        "-compression_level", "10", "-ac", "1", "-ar", "48000",
        "-application", "audio", "-avoid_negative_ts", "make_zero",
        "-f", "ogg",
        outPath
      ]);
      stderr = res.stderr;
    } catch (e) {
      if (/matches no streams|Stream map/i.test(String(e?.stderr || e?.message))) {
        throw new Error("El video no tiene audio.");
      }
      throw e;
    }
    const ogg = await fs.readFile(outPath);
    if (!ogg || ogg.length < 200) throw new Error("El audio del video está vacío o es muy corto.");
    return { ogg, realSeconds: parseFfmpegDuration(stderr) };
  } finally {
    await fs.unlink(outPath).catch(() => {});
  }
}

async function buildAudioMessage(sock, ogg, realSeconds, fallbackSeconds) {
  const { audioMessage } = await prepareWAMessageMedia(
    { audio: ogg, mimetype: "audio/ogg; codecs=opus", ptt: true },
    { upload: sock.waUploadToServer }
  );

  const sec = realSeconds > 0 ? realSeconds : fallbackSeconds > 0 ? fallbackSeconds : 5;
  audioMessage.seconds = Math.max(1, Math.min(MAX_DURATION, Math.round(sec)));
  audioMessage.ptt = true;
  audioMessage.mimetype = "audio/ogg; codecs=opus";
  if (!audioMessage.waveform || !audioMessage.waveform.length) {
    audioMessage.waveform = generateWaveform(ogg);
  }
  return audioMessage;
}

async function sendAudioSticker(sock, chat, stickerBuffer, audioMsg) {
  await ensurePatched();

  const prepared = await prepareWAMessageMedia(
    { sticker: stickerBuffer, isAnimated: true },
    { upload: sock.waUploadToServer }
  );

  prepared.stickerMessage.isAnimated = true;
  prepared.stickerMessage.audioMessage = audioMsg;

  const payload = {
    __proto__: prepared,
    audioStickerMessage: { message: prepared },
    messageContextInfo: { messageSecret: randomBytes(32) }
  };

  await sock.relayMessage(chat, payload, {});
}

/* ─────────────── Comando ─────────────── */

export default {
  name: ["audiosticker", "stickeraudio", "astick"],
  description: "Convierte un video en sticker con el audio del propio video.",
  category: "stickers",
  ownerOnly: false,

  async run({ sock, from, usedPrefix = ".", msg }) {
    const send = (t) => sock.sendMessage(from, { text: t }, { quoted: msg });
    const react = (emoji) => sock.sendMessage(from, { react: { text: emoji, key: msg.key } }).catch(() => {});

    const videoPath = path.join(os.tmpdir(), `as_vid_${randomBytes(6).toString("hex")}.mp4`);

    try {
      const video = findVideo(msg);
      if (!video) {
        return send(`🔊 Responde a un *video* con *${usedPrefix}audiosticker* y lo convierto en sticker con su audio.\n(Máx. ${MAX_DURATION}s)`);
      }

      await react("⏳");

      const buffer = await downloadVideo(video);
      await fs.writeFile(videoPath, buffer);

      const [rawWebp, audio] = await Promise.all([
        videoToAnimatedWebp(videoPath),
        videoToOggOpus(videoPath)
      ]);

      const stickerBuffer = await addStickerExif(rawWebp, config.botName || "Waguri Bot", AUTHOR);
      const audioMsg = await buildAudioMessage(sock, audio.ogg, audio.realSeconds, Number(video.seconds || 0));

      await sendAudioSticker(sock, from, stickerBuffer, audioMsg);
      await react("✅");
    } catch (error) {
      console.error("Error crítico en el comando audiosticker:", error);
      await react("❌");
      send(`❌ ${error?.message || error}`).catch(() => {});
    } finally {
      await fs.unlink(videoPath).catch(() => {});
    }
  }
};
