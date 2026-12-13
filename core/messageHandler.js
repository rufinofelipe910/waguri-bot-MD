import config from "../config.js";
import { log } from "./logger.js";
import { getPlugins } from "./pluginLoader.js";
import { db } from "../database/db.js";

const groupCache = new Map();
const prefixes = Array.isArray(config.prefix)
  ? config.prefix
  : [config.prefix];

export function invalidateGroupCache(groupJid) {
  groupCache.delete(groupJid);
}

export function registerGroupCacheEvents(sock) {
  sock.ev.on("group-participants.update", ({ id }) => {
    invalidateGroupCache(id);
  });
}

function cleanJid(jid = "") {
  if (!jid) return "";

  const atIndex = jid.lastIndexOf("@");

  if (atIndex === -1) {
    return jid.split(":")[0];
  }

  const userPart = jid.slice(0, atIndex).split(":")[0];
  const domainPart = jid.slice(atIndex + 1);

  return `${userPart}@${domainPart}`;
}

function bareUser(jid = "") {
  const cleaned = cleanJid(jid);
  const atIndex = cleaned.lastIndexOf("@");

  return atIndex === -1
    ? cleaned
    : cleaned.slice(0, atIndex);
}

function matchesParticipant(participant, targetJid) {
  const targetClean = cleanJid(targetJid);
  const targetBare = bareUser(targetJid);

  const candidates = [
    participant?.id,
    participant?.jid,
    participant?.phoneNumber,
    participant?.lid,
  ].filter(Boolean);

  return candidates.some(candidate => {
    const candidateClean = cleanJid(candidate);
    const candidateBare = bareUser(candidate);

    return (
      candidateClean === targetClean ||
      candidateBare === targetBare
    );
  });
}

function getMessagePushName(msg) {
  if (typeof msg?.pushName !== "string") {
    return "";
  }

  return msg.pushName.trim();
}

export async function handleMessage(
  sock,
  rawMsg,
  botLabel = "MAIN",
  mainBotNum = null,
  activeBotsLive = []
) {
  try {
    const msg = rawMsg;
    const from = msg.key?.remoteJid;

    if (!from) return;
    if (from === "status@broadcast") return;

    const isGroup = from.endsWith("@g.us");

    const senderJid = isGroup
      ? (
          msg.key?.participant ||
          msg.key?.participantAlt ||
          msg.participant ||
          ""
        )
      : from;

    const sender = cleanJid(senderJid);
    const botJid = cleanJid(sock.user?.id || "");

    // Nombre de perfil de WhatsApp enviado por el usuario.
    const pushName = getMessagePushName(msg);

    // Guardar automáticamente el nombre para utilizarlo
    // en comandos como TOP, perfil y rankings.
    if (sender && pushName) {
      try {
        const currentUser = db.getUser(sender);

        if (currentUser?.pushName !== pushName) {
          db.setUser(sender, {
            pushName,
          });
        }
      } catch (error) {
        log.warn(
          `[${botLabel}] No se pudo guardar pushName: ${error.message}`
        );
      }
    }

    const body =
      msg.message?.conversation ||
      msg.message?.extendedTextMessage?.text ||
      msg.message?.imageMessage?.caption ||
      msg.message?.videoMessage?.caption ||
      msg.message?.buttonsResponseMessage?.selectedButtonId ||
      msg.message?.listResponseMessage?.singleSelectReply?.selectedRowId ||
      "";

    const msgType = msg.message
      ? Object.keys(msg.message)[0] ?? "unknown"
      : "unknown";

    const msgTypeLabel =
      msgType === "conversation" ? "Texto" :
      msgType === "extendedTextMessage" ? "Texto" :
      msgType === "imageMessage" ? "🖼️ Imagen" :
      msgType === "videoMessage" ? "🎥 Video" :
      msgType === "audioMessage" ? "🎵 Audio" :
      msgType === "stickerMessage" ? "🎴 Sticker" :
      msgType === "documentMessage" ? "📄 Documento" :
      msgType === "ptvMessage" ? "📹 Nota de video" :
      msgType === "reactionMessage" ? "🔥 Reacción" :
      msgType === "contactMessage" ? "👤 Contacto" :
      msgType === "locationMessage" ? "📍 Ubicación" :
      "Otro";

    const usedPrefix = prefixes.find(p => body.startsWith(p)) ?? null;
    const isCmd = !!usedPrefix;

    if (msg.key?.fromMe && !isCmd) return;

    const afterPrefix = isCmd
      ? body.slice(usedPrefix.length).trim()
      : "";

    const parts = afterPrefix
      ? afterPrefix.split(/\s+/)
      : [];

    const cmdName = isCmd
      ? parts[0]?.toLowerCase() || ""
      : "";

    const args = isCmd ? parts.slice(1) : [];
    const text = args.join(" ");

    let groupName = "";
    let groupMeta = null;

    if (isGroup) {
      if (groupCache.has(from)) {
        groupMeta = groupCache.get(from);
        groupName = groupMeta?.subject || from;
      } else {
        try {
          groupMeta = await sock.groupMetadata(from);
          groupName = groupMeta?.subject || from;

          groupCache.set(from, groupMeta);

          setTimeout(() => {
            groupCache.delete(from);
          }, 10 * 60 * 1000);
        } catch {
          groupName = from;
        }
      }

      const primaryBot = db.getPrimary(from);

      if (primaryBot && cmdName !== "delprimary") {
        const myId = botJid.split("@")[0];

        if (primaryBot !== myId) return;
      }
    }

    const senderNum = sender.split("@")[0];

    const isOwner = config.ownerNumber.includes(senderNum);
    const isCoOwner = config.coOwners.includes(senderNum);

    const isMod =
      isOwner ||
      isCoOwner ||
      db.hasRole(senderNum, "mod");

    const isPremium =
      isMod ||
      db.hasRole(senderNum, "premium");

    let isAdmin = false;
    let isBotAdmin = false;

    if (isGroup && groupMeta?.participants) {
      const botParticipant = groupMeta.participants.find(
        participant => matchesParticipant(participant, botJid)
      );

      const senderParticipant = groupMeta.participants.find(
        participant =>
          matchesParticipant(participant, sender) ||
          matchesParticipant(participant, msg.key?.participantAlt)
      );

      isAdmin =
        senderParticipant?.admin === "admin" ||
        senderParticipant?.admin === "superadmin";

      isBotAdmin =
        botParticipant?.admin === "admin" ||
        botParticipant?.admin === "superadmin";

      if (!isAdmin && isOwner) {
        isAdmin = true;
      }
    }

    if (isGroup) {
      const groupData = db.getGroup(from);

      if (groupData?.adminMode && !isAdmin && !isMod) {
        return;
      }
    }

    log.message({
      from,
      sender,
      isGroup,
      groupName,
      body,
      isCmd,
      cmdName,
      botLabel,
      msgTypeLabel,
    });

    if (!isCmd) return;

    const plugins = getPlugins();
    const plugin = plugins.get(cmdName);

    if (!plugin) {
      return await sock.sendMessage(
        from,
        {
          text:
            `✖️ EƖ ᥴoᴍanძo "*${usedPrefix}${cmdName}*" ɴo ᧉxı𝗌ƚᧉ o ᧉ𝗌ƚ⍺ m⍺Ɩ ᧉsᥴꭇiƚo.\n` +
            `> usa *.help* para ver la lista de comandos.`,
        },
        { quoted: msg }
      );
    }

    const ctx = {
      sock,
      msg,
      from,
      sender,
      senderNum,
      pushName,
      botJid,
      botLabel,
      mainBotNum,
      activeBotsLive,
      isGroup,
      groupName,
      groupMeta,
      body,
      isCmd,
      cmdName,
      args,
      text,
      usedPrefix,
      isOwner,
      isCoOwner,
      isMod,
      isPremium,
      isAdmin,
      isBotAdmin,

      clearGroupCache: () => {
        groupCache.delete(from);
      },

      reply: async (content) => {
        if (typeof content === "string") {
          content = { text: content };
        }

        // No sobrescribir las menciones que envía el comando.
        if (
          content.text !== undefined &&
          !Array.isArray(content.mentions)
        ) {
          content.mentions = [sender];
        }

        try {
          return await sock.sendMessage(
            from,
            content,
            { quoted: msg }
          );
        } catch (e1) {
          log.warn(
            `[${botLabel}] reply con quoted falló (${e1.message}), reintentando sin quoted...`
          );

          try {
            return await sock.sendMessage(from, content);
          } catch (e2) {
            log.error(
              `[${botLabel}] reply sin quoted también falló: ${e2.message} | from: ${from}`
            );
          }
        }
      },

      react: async (emoji) => {
        try {
          return await sock.sendMessage(from, {
            react: {
              text: emoji,
              key: msg.key,
            },
          });
        } catch (error) {
          log.warn(
            `[${botLabel}] react falló: ${error.message} | from: ${from}`
          );
        }
      },
    };

    if (plugin.ownerOnly && !isOwner) {
      return ctx.reply("❌ Solo el owner puede usar este comando.");
    }

    if (plugin.modOnly && !isMod) {
      return ctx.reply("❌ Solo moderadores pueden usar este comando.");
    }

    if (plugin.botAdmin && isGroup && !isBotAdmin) {
      return ctx.reply("❌ El bot necesita ser admin del grupo.");
    }

    if (plugin.adminOnly && isGroup && !isAdmin && !isMod) {
      return ctx.reply(
        "❌ Solo administradores del grupo pueden usar este comando."
      );
    }

    if (plugin.premiumOnly && !isPremium) {
      return ctx.reply("⭐ Este comando es exclusivo para premium.");
    }

    if (plugin.groupOnly && !isGroup) {
      return ctx.reply("👥 Este comando solo funciona en grupos.");
    }

    if (plugin.privateOnly && isGroup) {
      return ctx.reply("📩 Este comando solo funciona en privado.");
    }

    const start = Date.now();

    try {
      await plugin.run(ctx);

      log.cmdExec({
        cmdName,
        sender: senderNum,
        success: true,
        ms: Date.now() - start,
        botLabel,
      });
    } catch (error) {
      log.cmdExec({
        cmdName,
        sender: senderNum,
        success: false,
        ms: Date.now() - start,
        botLabel,
      });

      log.error(`Comando ${cmdName}: ${error.message}`);

      await ctx.react("❌");

      if (error.message?.toLowerCase().includes("forbidden")) {
        await ctx.reply(
          "❌ No se pudo completar la acción: el bot necesita ser administrador del grupo."
        );
      } else {
        await ctx.reply(
          `❌ Error ejecutando \`${cmdName}\`:\n${error.message}`
        );
      }
    }
  } catch (error) {
    log.error(`handleMessage: ${error.message}`);
  }
}