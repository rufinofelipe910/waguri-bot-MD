import fs from "fs";
import path from "path";
import Database from "better-sqlite3";

import makeWASocket, {
  DisconnectReason,
  makeCacheableSignalKeyStore,
  fetchLatestBaileysVersion,
  initAuthCreds,
  BufferJSON,
  proto,
} from "@whiskeysockets/baileys";

import pino from "pino";
import { mkdir } from "fs/promises";

import { log } from "./logger.js";
import { db } from "../database/db.js";
import {
  handleMessage,
  registerGroupCacheEvents
} from "./messageHandler.js";

const SUBBOTS_DIR = "./sessions/subbots";

if (!fs.existsSync(SUBBOTS_DIR)) {
  fs.mkdirSync(SUBBOTS_DIR, { recursive: true });
}

export const activeBots = new Map();

const sockets = new Map();

let mainSock = null;

const logger = pino({ level: "silent" });

const PAIRING_TIMEOUT_MS = 60_000;
const CODE_TIMEOUT_MS = 45_000;

const claimedCmds = new Set();

// ======================================================
// UTILIDADES DE IDENTIFICACIÓN
// ======================================================

export function normalizeJid(jid) {
  if (!jid || typeof jid !== "string") return "";

  const clean = jid.trim();

  if (!clean) return "";

  const [user, server] = clean.split("@");

  if (!user || !server) return "";

  const normalizedUser = user.split(":")[0];

  if (!normalizedUser) return "";

  return `${normalizedUser}@${server}`;
}

export function getBotNumber(jid) {
  const normalized = normalizeJid(jid);

  if (!normalized) return "";

  return normalized.split("@")[0];
}

function getSocketJid(sock) {
  return normalizeJid(sock?.user?.id || "");
}

function getSocketLid(sock) {
  return normalizeJid(sock?.user?.lid || "");
}

function esLabelGenerico(label) {
  return (
    !label ||
    label === "Subbot" ||
    label === "MAIN" ||
    label.startsWith("SUB_")
  );
}

// ======================================================
// IDENTIFICACIÓN DE BOTS ACTIVOS
// ======================================================

export function getBotByJid(jid) {
  const target = normalizeJid(jid);

  if (!target) return null;

  for (const [id, bot] of activeBots.entries()) {
    const phone = normalizeJid(bot.jid);
    const lid = normalizeJid(bot.lid);

    if (target === phone || target === lid) {
      return {
        id,
        ...bot
      };
    }
  }

  return null;
}

export function getBotById(id) {
  const bot = activeBots.get(id);

  if (!bot) return null;

  return {
    id,
    ...bot
  };
}

export function getActiveBotsSnapshot() {
  return [...activeBots.entries()].map(([id, bot]) => ({
    id,
    label: bot.label || id,
    jid: normalizeJid(bot.jid),
    lid: normalizeJid(bot.lid),
    status: bot.status || "offline",
    isMain: !!bot.isMain
  }));
}

export function getOnlineBots() {
  return getActiveBotsSnapshot().filter(
    bot => bot.status === "online"
  );
}

// ======================================================
// IDENTIFICAR EL SOCKET QUE PROCESA EL MENSAJE
// ======================================================

export function getBotIdentity(sock) {
  const jid = getSocketJid(sock);
  const lid = getSocketLid(sock);

  for (const [id, bot] of activeBots.entries()) {
    const botJid = normalizeJid(bot.jid);
    const botLid = normalizeJid(bot.lid);

    if (
      (jid && jid === botJid) ||
      (lid && lid === botLid)
    ) {
      return {
        id,
        jid: botJid,
        lid: botLid,
        label: bot.label,
        status: bot.status,
        isMain: !!bot.isMain
      };
    }
  }

  return null;
}

// ======================================================
// CONTROL DEL BOT PRIMARIO
// ======================================================

export function getPrimaryBot(groupJid) {
  const primary = db.getPrimary(groupJid);

  if (!primary) return null;

  const normalized = normalizeJid(
    primary.includes("@")
      ? primary
      : `${primary}@s.whatsapp.net`
  );

  return getBotByJid(normalized);
}

export function isPrimaryBot(sock, groupJid) {
  const primary = db.getPrimary(groupJid);

  if (!primary) return true;

  const identity = getBotIdentity(sock);

  if (!identity) return false;

  const normalizedPrimary = normalizeJid(
    primary.includes("@")
      ? primary
      : `${primary}@s.whatsapp.net`
  );

  return (
    identity.jid === normalizedPrimary ||
    identity.lid === normalizedPrimary
  );
}

export function canBotRespond(sock, groupJid) {
  return isPrimaryBot(sock, groupJid);
}

// ======================================================
// CONTROL DE COMANDOS DUPLICADOS
// ======================================================

export function claimOnce(msgId) {
  if (!msgId) return false;

  if (claimedCmds.has(msgId)) return false;

  claimedCmds.add(msgId);

  setTimeout(() => {
    claimedCmds.delete(msgId);
  }, 30_000);

  return true;
}

// ======================================================
// RECONEXIONES
// ======================================================

function backoffDelay(attempt) {
  const base = 5000;

  const capped = Math.min(
    60_000,
    base * Math.pow(1.6, Math.min(attempt, 8))
  );

  return capped + Math.random() * 1500;
}

function isSessionRegistered(sessionDir) {
  const dbPath = path.join(sessionDir, "auth.db");

  if (!fs.existsSync(dbPath)) return false;

  try {
    const authDb = new Database(dbPath, {
      readonly: true,
      fileMustExist: true
    });

    const row = authDb
      .prepare("SELECT data FROM auth WHERE id = ?")
      .get("creds");

    authDb.close();

    if (!row) return false;

    const creds = JSON.parse(row.data);

    return !!creds.registered;

  } catch {
    return false;
  }
}

// ======================================================
// AUTENTICACIÓN SQLITE
// ======================================================

async function useSQLiteAuthState(sessionDir) {
  if (!fs.existsSync(sessionDir)) {
    fs.mkdirSync(sessionDir, { recursive: true });
  }

  const authDb = new Database(
    path.join(sessionDir, "auth.db")
  );

  authDb.pragma("journal_mode = WAL");

  authDb.exec(`
    CREATE TABLE IF NOT EXISTS auth (
      id TEXT PRIMARY KEY,
      data TEXT
    )
  `);

  const readData = (id) => {
    const row = authDb
      .prepare("SELECT data FROM auth WHERE id = ?")
      .get(id);

    return row
      ? JSON.parse(row.data, BufferJSON.reviver)
      : null;
  };

  const writeData = (data, id) => {
    authDb
      .prepare(`
        INSERT OR REPLACE INTO auth (id, data)
        VALUES (?, ?)
      `)
      .run(
        id,
        JSON.stringify(data, BufferJSON.replacer)
      );
  };

  const removeData = (id) => {
    authDb
      .prepare("DELETE FROM auth WHERE id = ?")
      .run(id);
  };

  let creds = readData("creds") || initAuthCreds();

  return {
    state: {
      creds,

      keys: {
        get: async (type, ids) => {
          const data = {};

          ids.forEach((id) => {
            let value = readData(`${type}-${id}`);

            if (
              type === "app-state-sync-key" &&
              value
            ) {
              value =
                proto.Message.AppStateSyncKeyData.fromObject(
                  value
                );
            }

            data[id] = value;
          });

          return data;
        },

        set: async (data) => {
          for (const category in data) {
            for (const id in data[category]) {
              const value = data[category][id];

              if (value) {
                writeData(
                  value,
                  `${category}-${id}`
                );
              } else {
                removeData(`${category}-${id}`);
              }
            }
          }
        }
      }
    },

    saveCreds: () => writeData(creds, "creds"),

    closeDb: () => {
      try {
        authDb.close();
      } catch {}
    }
  };
}

// ======================================================
// REGISTRAR BOT PRINCIPAL
// ======================================================

export function registerMainBot(sock, label = "MAIN") {
  mainSock = sock;

  const jid = getSocketJid(sock);
  const lid = getSocketLid(sock);

  const status = jid ? "online" : "connecting";

  const existing = jid
    ? db.getBot(jid)
    : null;

  const labelFinal = !esLabelGenerico(existing?.label)
    ? existing.label
    : label;

  activeBots.set("main", {
    label: labelFinal,
    jid,
    lid,
    status,
    isMain: true
  });

  if (jid) {
    const oldMains = db.getAllBots().filter(
      bot => bot.isMain && bot.jid !== jid
    );

    for (const old of oldMains) {
      db.setBot(
        old.jid,
        {
          isMain: false,
          status: "offline"
        },
        true
      );
    }

    db.setBot(jid, {
      label: labelFinal,
      jid,
      lid,
      status,
      isMain: true
    });

    global.mainBotNum = getBotNumber(jid);
  }

  if (!jid) {
    sock.ev.on(
      "connection.update",
      ({ connection }) => {
        if (connection !== "open") return;

        mainSock = sock;

        const currentJid = getSocketJid(sock);
        const currentLid = getSocketLid(sock);

        if (!currentJid) return;

        const existingNow = db.getBot(currentJid);

        const labelNow = !esLabelGenerico(existingNow?.label)
          ? existingNow.label
          : label;

        activeBots.set("main", {
          label: labelNow,
          jid: currentJid,
          lid: currentLid,
          status: "online",
          isMain: true
        });

        db.setBot(currentJid, {
          label: labelNow,
          jid: currentJid,
          lid: currentLid,
          status: "online",
          isMain: true
        });

        global.mainBotNum = getBotNumber(currentJid);
      }
    );
  }
}

export function getMainSock() {
  return mainSock;
}

export function getAllSockets() {
  const list = [];

  if (mainSock) {
    list.push(mainSock);
  }

  for (const entry of sockets.values()) {
    if (entry?.sock) {
      list.push(entry.sock);
    }
  }

  return list;
}

// ======================================================
// ACTUALIZAR ESTADO DE LOS BOTS
// ======================================================

export function updateBotStatus(id, data) {
  const current = activeBots.get(id) || {};

  const updated = {
    ...current,
    ...data
  };

  if (updated.jid) {
    updated.jid = normalizeJid(updated.jid);
  }

  if (updated.lid) {
    updated.lid = normalizeJid(updated.lid);
  }

  activeBots.set(id, updated);

  const targetKey = updated.jid || id;

  const existing = db.getBot(targetKey);

  if (
    !esLabelGenerico(existing?.label) &&
    data.label
  ) {
    updated.label = existing.label;
  }

  if (updated.jid) {
    db.deleteBot(id);
    db.setBot(updated.jid, updated);
  } else {
    db.setBot(id, updated);
  }
}

export async function removeSubbot(id) {
  if (!id) return false;

  const sock = sockets.get(id);

  try {
    if (sock) {
      sock.ev.removeAllListeners("connection.update");
      sock.ev.removeAllListeners("messages.upsert");

      try {
        await sock.logout();
      } catch {}

      sockets.delete(id);
    }

    activeBots.delete(id);
    db.deleteBot(id);

    return true;
  } catch (error) {
    console.error(`[SUBBOT] Error eliminando ${id}:`, error);
    return false;
  }
}

async function handleSockExit(id, sock, reason = "unknown") {
  if (!id || !sock) return;

  const currentSocket = sockets.get(id);

  // Evita que una conexión antigua modifique el estado de una nueva.
  if (currentSocket && currentSocket !== sock) return;

  console.log(`[SUBBOT] ${id} desconectado. Motivo: ${reason}`);

  sockets.delete(id);

  const existing = activeBots.get(id);

  if (existing) {
    updateBotStatus(id, {
      ...existing,
      status: "offline",
      isMain: false
    });
  }
}

export async function startSubbotConnection(id, options = {}) {
  if (!id) throw new Error("ID del subbot no proporcionado");

  if (sockets.has(id)) {
    const existingSocket = sockets.get(id);

    if (existingSocket?.user) {
      return existingSocket;
    }
  }

  const {
    printQR = false,
    browser = ["Waguri Bot", "Chrome", "1.0.0"]
  } = options;

  const { state, saveCreds } = await useSQLiteAuthState(id);

  const sock = makeWASocket({
    auth: state,
    printQRInTerminal: printQR,
    browser,
    logger: pino({ level: "silent" }),
    markOnlineOnConnect: false,
    syncFullHistory: false
  });

  sockets.set(id, sock);

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr && printQR) {
      console.log(`[SUBBOT] QR disponible para ${id}`);
    }

    if (connection === "open") {
      const identity = getBotIdentity(sock);

      updateBotStatus(id, {
        jid: identity.jid,
        lid: identity.lid,
        status: "online",
        label: id.toUpperCase(),
        isMain: false
      });

      console.log(`[SUBBOT] ${id} conectado correctamente`);
    }

    if (connection === "close") {
      const statusCode =
        lastDisconnect?.error?.output?.statusCode;

      const shouldReconnect =
        statusCode !== DisconnectReason.loggedOut &&
        statusCode !== DisconnectReason.badSession;

      await handleSockExit(id, sock, statusCode);

      if (shouldReconnect) {
        console.log(`[SUBBOT] Reconectando ${id}...`);

        setTimeout(async () => {
          try {
            if (!sockets.has(id)) {
              await startSubbotConnection(id, options);
            }
          } catch (error) {
            console.error(
              `[SUBBOT] Error reconectando ${id}:`,
              error
            );
          }
        }, backoffDelay(id));
      } else {
        console.log(
          `[SUBBOT] ${id} necesita volver a vincularse`
        );
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;

    for (const msg of messages) {
      if (!msg.message) continue;
      if (msg.key?.fromMe) continue;

      try {
        await handleMessage(
          sock,
          msg,
          id.toUpperCase()
        );
      } catch (error) {
        console.error(
          `[SUBBOT] Error procesando mensaje (${id}):`,
          error
        );
      }
    }
  });

  registerGroupCacheEvents(sock);

  return sock;
}

export async function launchSubbot(id, options = {}) {
  if (!id) {
    throw new Error("Debes proporcionar el ID del subbot");
  }

  try {
    if (sockets.has(id)) {
      const current = sockets.get(id);

      if (current?.user) {
        return current;
      }
    }

    return await startSubbotConnection(id, options);
  } catch (error) {
    console.error(
      `[SUBBOT] No se pudo iniciar ${id}:`,
      error
    );

    throw error;
  }
}

export async function requestSubbotCode(id, phoneNumber) {
  if (!id) {
    throw new Error("ID del subbot no proporcionado");
  }

  if (!phoneNumber) {
    throw new Error("Número de teléfono no proporcionado");
  }

  try {
    const sock = sockets.get(id);

    if (!sock) {
      throw new Error(
        `El subbot ${id} no tiene una conexión iniciada`
      );
    }

    if (sock.authState?.creds?.registered) {
      throw new Error(
        `El subbot ${id} ya está vinculado`
      );
    }

    const number = String(phoneNumber).replace(/\D/g, "");

    if (!number) {
      throw new Error("Número de teléfono inválido");
    }

    const code = await sock.requestPairingCode(number);

    return code;
  } catch (error) {
    console.error(
      `[SUBBOT] Error solicitando código para ${id}:`,
      error
    );

    throw error;
  }
}

export async function launchAllSubbots() {
  const bots = db.getAllBots();

  if (!Array.isArray(bots) || bots.length === 0) {
    console.log("[SUBBOT] No hay subbots registrados");
    return [];
  }

  const launched = [];

  for (const bot of bots) {
    const id = bot.id || bot.jid;

    if (!id) continue;

    try {
      await launchSubbot(id);

      launched.push(id);

      console.log(`[SUBBOT] Iniciado: ${id}`);
    } catch (error) {
      console.error(
        `[SUBBOT] Error iniciando ${id}:`,
        error
      );
    }
  }

  return launched;
}

export async function broadcastReaccionCanal(
  channelJid,
  messageId,
  emoji = "❤️"
) {
  if (!channelJid || !messageId) {
    throw new Error(
      "Debes proporcionar el canal y el ID del mensaje"
    );
  }

  const allSockets = getAllSockets();

  const results = [];

  for (const [id, sock] of allSockets.entries()) {
    if (!sock?.user) continue;

    try {
      await sock.sendMessage(channelJid, {
        react: {
          text: emoji,
          key: {
            remoteJid: channelJid,
            id: messageId
          }
        }
      });

      results.push({
        id,
        success: true
      });
    } catch (error) {
      results.push({
        id,
        success: false,
        error: error.message
      });

      console.error(
        `[SUBBOT] Error reaccionando con ${id}:`,
        error
      );
    }
  }

  return results;
}