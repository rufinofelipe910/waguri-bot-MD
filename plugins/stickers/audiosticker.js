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
const MAX_DURATION = 25;      // segundos máximos de audio
const SESSION_SECONDS = 60;   // tiempo para enviar el audio tras guardar el sticker
const AUTHOR = "𝓡𝓮𝔂 𝓡𝓾𝓯𝓲𝓷𝓸 👑";

// Sesiones en memoria (sobreviven a recargas de plugins)
if (!globalThis.__audioStickerSessions) globalThis.__audioStickerSessions = new Map();
const sessions = globalThis.__audioStickerSessions;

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

/* ─────────────── Lectura de mensajes y medios ─────────────── */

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

// Devuelve { kind, node, dlType, seconds, isAnimated } o null
function detectMedia(content) {
  if (!content) return null;
  if (content.imageMessage)   return { kind: "image",   node: content.imageMessage,   dlType: "image",   seconds: 0 };
  if (content.videoMessage)   return { kind: "video",   node: content.videoMessage,   dlType: "video",   seconds: Number(content.videoMessage.seconds || 0) };
  if (content.stickerMessage) return { kind: "sticker", node: content.stickerMessage, dlType: "sticker", seconds: 0, isAnimated: Boolean(content.stickerMessage.isAnimated) };
  if (content.audioMessage)   return { kind: "audio",   node: content.audioMessage,   dlType: "audio",   seconds: Number(content.audioMessage.seconds || 0) };
  return null;
}

async function downloadBuffer(media) {
  const stream = await downloadContentFromMessage(media.node, media.dlType);
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const buf = Buffer.concat(chunks);
  if (!buf.length) throw new Error("No se pudo descargar el archivo.");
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

/* ─────────────── Conversión de medios ─────────────── */

async function videoToAnimatedWebp(buffer) {
  const id = randomBytes(6).toString("hex");
  const inPath = path.join(os.tmpdir(), `as_vid_${id}.mp4`);
  const outPath = path.join(os.tmpdir(), `as_out_${id}.webp`);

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
    await fs.writeFile(inPath, buffer);
    let webp = null;
    for (const [fps, qv] of [[10, 50], [8, 36], [6, 24], [5, 16]]) {
      webp = await encode(fps, qv);
      if (webp.length <= 880 * 1024) break;
    }
    return webp;
  } finally {
    await fs.unlink(inPath).catch(() => {});
    await fs.unlink(outPath).catch(() => {});
  }
}

async function imageToWebp(buffer) {
  try {
    const sharp = (await import("sharp")).default;
    return await sharp(buffer, { animated: true })
      .rotate()
      .resize(512, 512, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .webp({ quality: 82 })
      .toBuffer();
  } catch {
    const id = randomBytes(6).toString("hex");
    const inPath = path.join(os.tmpdir(), `as_img_${id}.jpg`);
    const outPath = path.join(os.tmpdir(), `as_img_out_${id}.webp`);
    try {
      await fs.writeFile(inPath, buffer);
      await execFileAsync("ffmpeg", [
        "-y", "-i", inPath,
        "-vf", "scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000,setsar=1",
        "-c:v", "libwebp", "-lossless", "0", "-q:v", "80", "-an",
        outPath
      ]);
      return await fs.readFile(outPath);
    } finally {
      await fs.unlink(inPath).catch(() => {});
      await fs.unlink(outPath).catch(() => {});
    }
  }
}

async function buildSticker(buffer, kind, packname, author) {
  let webp = buffer;
  if (kind === "video") webp = await videoToAnimatedWebp(buffer);
  else if (kind === "image") webp = await imageToWebp(buffer);
  return await addStickerExif(webp, packname, author);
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

async function toOggOpus(buffer, ext) {
  const id = randomBytes(6).toString("hex");
  const inPath = path.join(os.tmpdir(), `ptt_in_${id}.${ext}`);
  const outPath = path.join(os.tmpdir(), `ptt_out_${id}.ogg`);
  try {
    await fs.writeFile(inPath, buffer);
    const { stderr } = await execFileAsync("ffmpeg", [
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
    const ogg = await fs.readFile(outPath);
    if (!ogg || ogg.length < 200) throw new Error("El audio está vacío o es demasiado corto.");
    return { ogg, realSeconds: parseFfmpegDuration(stderr) };
  } finally {
    await fs.unlink(inPath).catch(() => {});
    await fs.unlink(outPath).catch(() => {});
  }
}

async function buildAudioMessage(sock, buffer, ext, fallbackSeconds = 0) {
  const { ogg, realSeconds } = await toOggOpus(buffer, ext);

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

async function sendAudioSticker(sock, chat, stickerBuffer, isAnimated, audioMsg) {
  await ensurePatched();

  const prepared = await prepareWAMessageMedia(
    { sticker: stickerBuffer, isAnimated },
    { upload: sock.waUploadToServer }
  );

  prepared.stickerMessage.isAnimated = Boolean(isAnimated);
  prepared.stickerMessage.audioMessage = audioMsg;

  const payload = {
    __proto__: prepared,
    audioStickerMessage: { message: prepared },
    messageContextInfo: { messageSecret: randomBytes(32) }
  };

  await sock.relayMessage(chat, payload, {});
}

/* ─────────────── Sesiones ─────────────── */

function clearSession(key) {
  const s = sessions.get(key);
  if (s?.timer) clearTimeout(s.timer);
  sessions.delete(key);
}

/* ─────────────── Comando ─────────────── */

export default {
  name: ["audiosticker", "stickeraudio", "astick"],
  description: "Crea un sticker con sonido (imagen/video/sticker + audio).",
  category: "stickers",
  ownerOnly: false,

  async run({ sock, from, senderNum, usedPrefix = ".", msg, args, text }) {
    const cmd = "audiosticker";
    const send = (t) => sock.sendMessage(from, { text: t }, { quoted: msg });
    const react = (emoji) => sock.sendMessage(from, { react: { text: emoji, key: msg.key } }).catch(() => {});

    try {
      const argText = String(Array.isArray(args) ? args.join(" ") : (text ?? args ?? "")).trim();
      const key = `${from}:${senderNum}`;
      const session = sessions.get(key);

      // Cancelar
      if (/^(cancel|cancelar|batal|stop)$/i.test(argText)) {
        if (!session) return send("⚠️ No tienes ninguna sesión de sticker de audio activa.");
        clearSession(key);
        return send("✅ Sesión cancelada.");
      }

      const ownContent = unwrap(msg.message || {});
      const quotedContent = getQuotedContent(ownContent);
      const ownMedia = detectMedia(ownContent);
      const quotedMedia = detectMedia(quotedContent);

      const isVisual = (m) => m && (m.kind === "image" || m.kind === "video" || m.kind === "sticker");

      // ── Paso 2: ya hay sesión → buscamos el audio ──
      if (session && !session.processing) {
        const audioSource =
          [ownMedia, quotedMedia].find(m => m?.kind === "audio") ||
          [ownMedia, quotedMedia].find(m => m?.kind === "video");

        if (audioSource) {
          session.processing = true;
          await react("⏳");
          try {
            const buf = await downloadBuffer(audioSource);
            const ext = audioSource.kind === "video"
              ? "mp4"
              : /ogg|opus/i.test(audioSource.node.mimetype || "") ? "ogg"
              : /mp4|m4a|aac/i.test(audioSource.node.mimetype || "") ? "m4a"
              : "mp3";

            const audioMsg = await buildAudioMessage(sock, buf, ext, audioSource.seconds);
            await sendAudioSticker(sock, from, session.stickerBuffer, session.isAnimated, audioMsg);
            clearSession(key);
            return await react("✅");
          } catch (err) {
            session.processing = false;
            console.error("[AUDIOSTICKER] Error al unir audio:", err);
            await react("❌");
            return send(`❌ No pude unir el audio al sticker: ${err?.message || err}`);
          }
        }
        // sesión activa pero sin audio: recordamos qué falta (si no mandó otro visual nuevo)
        if (!isVisual(ownMedia) && !isVisual(quotedMedia)) {
          const rem = Math.max(1, Math.ceil((session.expiresAt - Date.now()) / 1000));
          return send(
            `⏳ Tu sesión sigue activa (${rem}s).\n` +
            `Responde a un *audio, nota de voz o video* con *${usedPrefix}${cmd}*.\n` +
            `Para cancelar: *${usedPrefix}${cmd} cancelar*`
          );
        }
      }

      // ── Paso 1: guardar el sticker ──
      const visual = isVisual(ownMedia) ? ownMedia : isVisual(quotedMedia) ? quotedMedia : null;

      if (!visual) {
        return send(
          `🔊 *STICKER DE AUDIO*\n\n` +
          `*Paso 1:* responde a una imagen, video, GIF o sticker con *${usedPrefix}${cmd}*\n` +
          `*Paso 2:* responde a un audio, nota de voz o video con *${usedPrefix}${cmd}*\n\n` +
          `• Audio máximo: ${MAX_DURATION}s\n` +
          `• Tienes ${SESSION_SECONDS}s entre un paso y otro\n` +
          `• Cancelar: *${usedPrefix}${cmd} cancelar*`
        );
      }

      if (visual.kind === "video" && visual.seconds > MAX_DURATION) {
        return send(`⚠️ El video dura ${visual.seconds}s. El máximo es ${MAX_DURATION}s.`);
      }

      await react("⏳");
      const buf = await downloadBuffer(visual);
      const packname = config.botName || "Waguri Bot";
      const stickerBuffer = await buildSticker(buf, visual.kind, packname, AUTHOR);

      const isAnimated =
        visual.kind === "video" ||
        (visual.kind === "sticker" && Boolean(visual.isAnimated));

      clearSession(key);
      const timer = setTimeout(() => {
        if (sessions.has(key)) {
          sessions.delete(key);
          sock.sendMessage(from, {
            text: `⏰ Tu sesión de sticker de audio expiró (${SESSION_SECONDS}s). Vuelve a empezar con *${usedPrefix}${cmd}*.`
          }, { quoted: msg }).catch(() => {});
        }
      }, SESSION_SECONDS * 1000);

      sessions.set(key, {
        stickerBuffer,
        isAnimated,
        expiresAt: Date.now() + SESSION_SECONDS * 1000,
        processing: false,
        timer
      });

      await react("✅");
      return send(
        `🔊 *SESIÓN ACTIVA*\n` +
        `Sticker guardado (${isAnimated ? "animado" : "estático"}).\n\n` +
        `Ahora responde a un *audio, nota de voz o video* con *${usedPrefix}${cmd}*\n` +
        `⏱️ Tienes ${SESSION_SECONDS}s • Audio máx. ${MAX_DURATION}s\n` +
        `Cancelar: *${usedPrefix}${cmd} cancelar*`
      );
    } catch (error) {
      console.error("Error crítico en el comando audiosticker:", error);
      await react("❌");
      send(`❌ Ocurrió un error: ${error?.message || error}`).catch(() => {});
    }
  }
};
