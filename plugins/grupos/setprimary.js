import { db } from '../../database/db.js'
import { activeBots } from '../../core/subbotManager.js'

export default {
  name: ['setprimary', 'botprincipal'],
  description: 'Establece un bot como primario del grupo',
  category: 'grupos',
  groupOnly: true,
  adminOnly: true,

  async run({ from, msg, react, reply }) {

    const parseJid = (jid) => {
      if (!jid) return null
      return jid.split(':')[0].split('@')[0]
    }

    const quoted = msg.message?.extendedTextMessage?.contextInfo
      || msg.message?.imageMessage?.contextInfo
      || msg.message?.videoMessage?.contextInfo

    const quotedSender = parseJid(quoted?.participant)

    // MOSTRAR BOTS DISPONIBLES
    if (!quotedSender) {

      const botsActivos = [...activeBots.entries()]
        .filter(([, bot]) => bot.status === 'online')

      if (!botsActivos.length) {
        return await reply({
          text: '⚠️ No hay sub-bots conectados actualmente.'
        })
      }

      let texto = `🤖 *Selecciona el bot primario*\n\n`

      for (const [, bot] of botsActivos) {
        const numero = parseJid(bot.jid) || 'N/A'

        texto += `✦ *${bot.label || 'Sub-Bot'}*\n`
        texto += `   @${numero}\n\n`
      }

      texto += `💡 Responde a un mensaje del bot que deseas establecer como primario y ejecuta *.setprimary*.\n\n`
      texto += `⚔️ _Waguri Bot MD | Rey Rufino_`

      return await reply({ text: texto })
    }

    // COMPROBAR QUE EL BOT SELECCIONADO ESTÁ ACTIVO
    const botSeleccionado = [...activeBots.values()].find(
      bot => parseJid(bot.jid) === quotedSender &&
             bot.status === 'online'
    )

    if (!botSeleccionado) {
      return await reply({
        text:
          `❌ *Bot no disponible*\n\n` +
          `El bot seleccionado no está conectado o no pertenece a los bots activos.\n\n` +
          `⚔️ _Waguri Bot MD | Rey Rufino_`
      })
    }

    // COMPROBAR SI YA ES EL PRIMARIO
    const current = parseJid(db.getPrimary(from))

    if (current === quotedSender) {
      return await reply({
        text: `⚠️ Este bot ya es el primario del grupo.`
      })
    }

    // ESTABLECER BOT PRIMARIO
    db.setPrimary(from, quotedSender)

    await react('✅')

    await reply({
      text:
        `✅ *Bot primario establecido*\n\n` +
        `🤖 *${botSeleccionado.label || 'Sub-Bot'}*\n` +
        `📱 Número: ${quotedSender}\n\n` +
        `Este bot será el único autorizado para responder en este grupo.\n` +
        `Los demás sub-bots permanecerán conectados, pero no responderán.\n\n` +
        `🌸 _Waguri Bot MD | Rey Rufino_`
    })
  }
}