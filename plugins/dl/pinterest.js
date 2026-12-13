import axios from "axios";
import {
  generateWAMessageFromContent,
  generateWAMessage,
  delay
} from "@whiskeysockets/baileys";

const API_URL = "https://api.evogb.org/search/pinterestv2";
const API_KEY = "evogb-ZZCObxwB";

async function sendAlbumMessage(sock, jid, medias, options = {}) {
  if (medias.length < 2) {
    throw new RangeError("Se necesitan al menos 2 imágenes.");
  }

  const caption = options.caption || "";
  const quoted = options.quoted || null;

  const album = generateWAMessageFromContent(
    jid,
    {
      messageContextInfo: {},
      albumMessage: {
        expectedImageCount: medias.length
      }
    },
    quoted ? { quoted } : {}
  );

  await sock.relayMessage(
    album.key.remoteJid,
    album.message,
    { messageId: album.key.id }
  );

  for (let i = 0; i < medias.length; i++) {
    const img = await generateWAMessage(
      jid,
      {
        image: medias[i].data,
        ...(i === 0 ? { caption } : {})
      },
      {
        upload: sock.waUploadToServer
      }
    );

    img.message.messageContextInfo = {
      messageAssociation: {
        associationType: 1,
        parentMessageKey: album.key
      }
    };

    await sock.relayMessage(
      img.key.remoteJid,
      img.message,
      { messageId: img.key.id }
    );

    await delay(700);
  }

  return album;
}

export default {
  name: ["pinterest", "pin"],
  description: "Busca imágenes en Pinterest",
  category: "dl",
  ownerOnly: false,

  async run({ sock, from, msg, text, usedPrefix, react, reply }) {
    try {
      await react("⏳");

      if (!text || !text.trim()) {
        await react("❌");

        return await reply({
          text:
            `✨ ═══ 🌈 *PINTEREST* 🌈 ═══ ✨\n\n` +
            `❌ Debes escribir qué buscar.\n\n` +
            `💡 *Uso:*\n` +
            `✦ ${usedPrefix}pinterest Milo J\n` +
            `✦ ${usedPrefix}pin anime wallpaper\n\n` +
            `⚔️ _Waguri bot MD | Rey Rufino_`
        });
      }

      await reply({
        text:
          `✨ ═══ 🌈 *PINTEREST* 🌈 ═══ ✨\n\n` +
          `🔍 _Buscando imágenes de_ *${text}*...\n` +
          `⏳ _Espera un momento..._`
      });

      // Consultar API con el parámetro correcto: query
      const { data } = await axios.get(API_URL, {
        params: {
          key: API_KEY,
          query: text.trim()
        },
        timeout: 30000
      });

      // Validar respuesta
      if (
        !data ||
        data.status !== true ||
        !data.response ||
        !Array.isArray(data.response.pins)
      ) {
        throw new Error("La API no devolvió resultados válidos.");
      }

      // Obtener imágenes originales
      const images = data.response.pins
        .map(pin => ({
          url:
            pin.media?.images?.orig?.url ||
            pin.media?.images?.large?.url,
          title: pin.title || "Pinterest"
        }))
        .filter(item =>
          typeof item.url === "string" &&
          item.url.startsWith("https://")
        )
        .slice(0, 10);

      if (images.length < 2) {
        await react("❌");

        return await reply({
          text:
            `✨ ═══ 🌈 *PINTEREST* 🌈 ═══ ✨\n\n` +
            `❌ No se encontraron suficientes imágenes para *${text}*.\n\n` +
            `⚔️ _Waguri bot MD | Rey Rufino_`
        });
      }

      // Preparar álbum
      const medias = images.map(item => ({
        type: "image",
        data: {
          url: item.url
        }
      }));

      const caption =
        `✨ ═══ 🌈 *PINTEREST* 🌈 ═══ ✨\n\n` +
        `🔎 *Búsqueda:* ${text}\n` +
        `🖼️ *Imágenes:* ${medias.length}\n` +
        `🌐 *Fuente:* Pinterest\n\n` +
        `⚔️ _Waguri bot MD | Rey Rufino_`;

      // Enviar álbum
      await sendAlbumMessage(
        sock,
        from,
        medias,
        {
          caption,
          quoted: msg
        }
      );

      await react("✅");

    } catch (error) {
      await react("❌");

      console.error(
        "ERROR PINTEREST:",
        error.response?.data || error
      );

      let errorMessage = error.message;

      if (error.response?.status === 400) {
        errorMessage = "La API rechazó la consulta. Comprueba los parámetros.";
      } else if (error.response?.status === 401) {
        errorMessage = "API Key incorrecta o no autorizada.";
      } else if (error.response?.status === 403) {
        errorMessage = "Acceso denegado por la API.";
      } else if (error.response?.status === 404) {
        errorMessage = "Endpoint de Pinterest no encontrado.";
      } else if (error.response?.status === 429) {
        errorMessage = "Demasiadas solicitudes. Inténtalo más tarde.";
      } else if (error.code === "ECONNABORTED") {
        errorMessage = "Tiempo de espera agotado.";
      }

      await reply({
        text:
          `✨ ═══ 🌈 *PINTEREST* 🌈 ═══ ✨\n\n` +
          `❌ *Error:* ${errorMessage}\n\n` +
          `🌸 _Waguri bot MD | Rey Rufino_`
      });
    }
  }
};