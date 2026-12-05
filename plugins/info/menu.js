import axios from "axios";
import { prepareWAMessageMedia, generateWAMessageFromContent } from "@whiskeysockets/baileys";
import { getPlugins } from "../../core/pluginLoader.js";
import { db } from "../../database/db.js";
import config from "../../config.js";

let bannerCache    = null
let bannerCacheTime = 0
let mediaCache     = null
let mediaCacheTime  = 0
let lastUsedUrl     = null

async function getBuffer(url) {
  try {
    const res = await axios({ method: "get", url, responseType: "arraybuffer" });
    return Buffer.from(res.data);
  } catch (e) {
    throw new Error(`Error descargando imagen: ${e.message}`);
  }
}
async function getBannerBuffer(url) {
  if (bannerCache && lastUsedUrl === url && Date.now() - bannerCacheTime < 3600000) return bannerCache
  bannerCache = await getBuffer(url)
  bannerCacheTime = Date.now()
  lastUsedUrl = url
  return bannerCache
}

// Días que faltan para Navidad (0 = hoy es Navidad)
function diasParaNavidad() {
  const hoy = new Date()
  let navidad = new Date(hoy.getFullYear(), 11, 25)
  const hoySinHora = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate())
  if (hoySinHora > navidad) navidad = new Date(hoy.getFullYear() + 1, 11, 25)
  return Math.round((navidad - hoySinHora) / 86400000)
}

const catNombres = {
  "info":     "𝙸𝙽𝙵𝙾",
  "misc":     "𝙼𝙸𝚂𝙲",
  "dl":       "𝙳𝙻",
  "grupos":   "𝙶𝚁𝙾𝚄𝙿",
  "owner":    "𝙾𝚆𝙽𝙴𝚁",
  "utils":    "𝚄𝚃𝙸𝙻𝚂",
  "stickers": "𝚂𝚃𝙸𝙲𝙺𝙴𝚁𝚂",
  "sockets":  "𝚂𝙾𝙲𝙺𝙴𝚃𝚂",
  "ia":       "𝙸𝙰",
  "economy":  "𝙴𝙲𝙾𝙽𝙾𝙼𝚈",
  "anime":    "𝙰𝙽𝙸𝙼𝙴",
  "gacha":    "𝙶𝙰𝙲𝙷𝙰",
  "fun":      "𝙵𝚄𝙽",
}

// Emoji navideño por categoría
const catEmojis = {
  "info":     "🎄",
  "misc":     "🧦",
  "dl":       "🎁",
  "grupos":   "⛄",
  "owner":    "👑",
  "utils":    "🔔",
  "stickers": "⭐",
  "sockets":  "🦌",
  "ia":       "❄️",
  "economy":  "🍪",
  "anime":    "🎅",
  "gacha":    "🎀",
  "fun":      "🎉",
}

const catDescripciones = {
  "info":     "🎄 Comandos de información.",
  "misc":     "🎄 Comandos misc.",
  "dl":       "🎄 Comandos de descargas.",
  "grupos":   "🎄 Comandos para gestionar grupos.",
  "owner":    "🎄 Comandos de owner.",
  "utils":    "🎄 Comandos útiles.",
  "stickers": "🎄 Comandos para gestionar stickers.",
  "sockets":  "🎄 Comandos para subbots.",
  "ia":       "🎄 Comandos para inteligencia artificial.",
  "economy":  "🎄 Comandos de economía.",
  "anime":    "🎄 Comandos de reacciones anime.",
  "gacha":    "🎄 Comandos de gacha y waifus.",
  "fun":      "🎄 Comandos de entretenimiento y diversión.",
}

export default {
  name: ["menu", "help", "ayuda"],
  description: "Muestra el menú del sistema.",
  category: "info",
  ownerOnly: false,

  async run({ sock, from, senderNum, isGroup, groupName, usedPrefix, msg }) {
    try {
      const lugar = isGroup ? groupName : "Chat Privado";

      // Obtener el JID limpio del remitente para las menciones
      const senderJid = msg.key.participant || msg.key.remoteJid || `${senderNum}@s.whatsapp.net`

      const currentBotNum = sock.user?.id ? sock.user.id.split('@')[0].split(':')[0].replace(/\D/g, '') : '';
      const currentBotJid = currentBotNum ? `${currentBotNum}@s.whatsapp.net` : '';

      let botData = db.getBot(currentBotJid) || db.getBot('main');

      const esLabelAutomatico = botData?.label?.startsWith('SUB_') || botData?.label === 'Subbot' || botData?.label === 'MAIN'
      const nombreBot = (esLabelAutomatico || !botData?.label ? config.botName : botData.label).replace(/@\d+/g, '').trim();

      const urlFoto = botData?.banner || "https://cdn.dix.lat/me/oupq_20260827-c91x-heg0-3ef3.jpg";

      const esVerdaderoMain = botData?.isMain === true || botData?.isMain === 1;
      const tipoBot = esVerdaderoMain ? "Bot Principal" : "Subbot";

      const linkMatch = "https://starapi-rosy.vercel.app";

      const esOwnerOCoOwner = config.ownerNumber?.includes(senderNum) || config.coOwners?.includes(senderNum)

      const plugins    = getPlugins()
      const categories = {}

      for (const [, plugin] of plugins) {
        const cat = plugin.category || "misc"
        if (cat === "owner" && !esOwnerOCoOwner) continue
        if (!categories[cat]) categories[cat] = new Set()
        const names = Array.isArray(plugin.name) ? plugin.name : [plugin.name]
        categories[cat].add(names[0])
      }

      // Cuenta regresiva navideña
      const dias = diasParaNavidad()
      const cuentaNavidad = dias === 0
        ? "🎅 ¡Feliz Navidad! 🎁"
        : dias === 1
          ? "🎅 ¡Mañana es Navidad!"
          : `🎅 Faltan ${dias} días para Navidad`

      let textoMenu = `❄️ ⛄ ❄️ 🎄 ❄️ ⛄ ❄️ 🎄 ❄️\n`;
      textoMenu += `╭─🎄 𝐇𝐨𝐥𝐚 *@${senderNum}* 🎄─╮\n`;
      textoMenu += `┃ 🎅 Soy "${nombreBot}"\n`;
      textoMenu += `┃ ✨ ¡Felices fiestas!\n`;
      textoMenu += `╰────────────╯\n`;
      textoMenu += `╭━━━━━━━━━━━━━━━━━━\n`;
      textoMenu += `│ 🎁 𝚃𝙸𝙿𝙾 : ${tipoBot}\n`;
      textoMenu += `│ 🖥️ 𝚂𝙸𝚂𝚃𝙴𝙼𝙰 : Android\n`;
      textoMenu += `│ 👤 𝚄𝚂𝙴𝚁 : @${senderNum}\n`;
      textoMenu += `│ 🔗 𝚄𝚁𝙻 : ${linkMatch}\n`;
      textoMenu += `│ ${cuentaNavidad}\n`;
      textoMenu += `╰━━━━━━━━━━━━━━━━━━\n\n`;

      for (const [cat, cmds] of Object.entries(categories)) {
        const categoriaLimped = cat.toLowerCase().trim();
        const nombreFormateado = catNombres[categoriaLimped] || categoriaLimped.toUpperCase();
        const descripcion = catDescripciones[categoriaLimped] || "🎄 Comandos.";
        const emojiCat = catEmojis[categoriaLimped] || "🎁";

        textoMenu += `${emojiCat} ⌈ 𝙎𝙀𝘾𝙏𝙊𝙍 ⌋ *${nombreFormateado}* ${emojiCat}\n`;
        textoMenu += `${descripcion}\n`;

        for (const cmd of cmds) {
          textoMenu += `  🎁 *${usedPrefix}${cmd}*\n`;
        }

        textoMenu += `\n`;
      }

      textoMenu += `╭━─━─━─━─━─━─━─━╮\n`;
      textoMenu += `  🎄 ᴘᴏᴡᴇʀᴇᴅ ʙʏ 𝓡𝓮𝔂 𝓡𝓾𝚏𝚒𝓷𝓸 🎅\n`;
      textoMenu += `  ⛄ ¡Feliz Navidad y próspero Año Nuevo! 🎆\n`;
      textoMenu += `🔗 ${linkMatch}\n`;
      textoMenu += `╰━─━─━─━─━─━─━─━╯\n`;
      textoMenu += `❄️ ⛄ ❄️ 🎄 ❄️ ⛄ ❄️ 🎄 ❄️`;

      let imgBanner
      if (mediaCache && lastUsedUrl === urlFoto && Date.now() - mediaCacheTime < 3600000) {
        imgBanner = mediaCache
      } else {
        const bufferBanner = await getBannerBuffer(urlFoto)
        const mediaBanner  = await prepareWAMessageMedia(
          { image: bufferBanner },
          { upload: sock.waUploadToServer, mediaTypeOverride: "thumbnail-link" }
        )
        imgBanner      = mediaBanner.imageMessage
        mediaCache     = imgBanner
        mediaCacheTime = Date.now()
      }

      const getTs = (ts) => typeof ts === "object" ? Number(ts.low || ts) : Number(ts);

      const content = {
        extendedTextMessage: {
          endCardTiles: [],
          text: textoMenu,
          matchedText: linkMatch,
          canonicalUrl: linkMatch,
          description: `🎄 Powered by 𝓡𝓮𝔂 𝓡𝓾𝚏𝚒𝓷𝓸 🎅 | ${nombreBot}`,
          title: `🎄 ${nombreBot.toUpperCase()} 🎄`,
          previewType: 0,
          jpegThumbnail: imgBanner.jpegThumbnail,
          thumbnailDirectPath: imgBanner.directPath,
          thumbnailSha256: imgBanner.fileSha256,
          thumbnailEncSha256: imgBanner.fileEncSha256,
          mediaKey: imgBanner.mediaKey,
          mediaKeyTimestamp: getTs(imgBanner.mediaKeyTimestamp),
          thumbnailHeight: imgBanner.height || 1080,
          thumbnailWidth: imgBanner.width || 1920,
          inviteLinkGroupTypeV2: 0,
          contextInfo: {
            // Aseguramos pasar el JID completo en mentionedJid para que se mencione de verdad
            mentionedJid: [senderJid],
            isForwarded: true,
            forwardingScore: 1,
            forwardedNewsletterMessageInfo: {
              newsletterJid: "120363423258391692@newsletter",
              newsletterName: "ε(´｡•᎑•)っ 𝚆𝚊𝚐𝚞𝚛𝚒 𝙱𝚘𝚝 っ(´｡•᎑•)っ",
              serverMessageId: -1
            }
          }
        }
      };

      const waMsg = generateWAMessageFromContent(from, content, { userJid: sock.user?.id, quoted: msg })
      await sock.relayMessage(from, waMsg.message, { messageId: waMsg.key.id })

    } catch (error) {
      console.error("Error crítico en el comando menu:", error);
    }
  }
};
