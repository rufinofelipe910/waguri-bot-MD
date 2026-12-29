import { db } from '../../database/db.js'
import { activeBots } from '../../core/subbotManager.js'

export default {
  name: ['setprimary', 'botprincipal'],
  description: 'Establece un bot como primario del grupo',
  category: 'grupos',
  groupOnly: true,
  adminOnly: true,

  async run({ from, msg, react, reply }) {

    const normalize = (jid) => {
      if (!jid) return null

      return jid.split(':')[0].split('@')[0]
    }

    const quoted =
      msg.message?.extendedTextMessage?.contextInfo ||
      msg.message?.imageMessage?.contextInfo ||
      msg.message?.videoMessage?.contextInfo

    const participant = quoted?.participant

    // MOSTRAR BOTS ACTIVOS
    if (!participant) {

      const bots = [...activeBots.entries()]
        .filter(([, bot]) => bot.status === 'online')

      if (!bots.length) {
        return reply({
          text: '⚠️ No hay bots conectados actualmente.'
        })
      }

      let text = `🤖 *BOTS DISPONIBLES*\n\n`

      for (const [id, bot] of bots) {
        const number = normalize(bot.jid) || 'N/A'

        text += `✦ *${bot.label || id}*\n`
        text += `📱 ${number}\n\n`
      }

      text += `💡 Responde al mensaje del bot que deseas seleccionar y ejecuta *.setprimary*.\n\n`
      text += `⚔️ _Waguri Bot MD | Rey Rufino_`

      return reply({ text })
    }

    // IDENTIFICAR EL BOT CITADO
    const quotedId = normalize(participant)

    const selected = [...activeBots.entries()].find(([id, bot]) => {

      if (bot.status !== 'online') return false

      const phone = normalize(bot.jid)
      const lid = normalize(bot.lid)

      return quotedId === phone || quotedId === lid
    })

    if (!selected) {
      return reply({
        text:
          `❌ *No se pudo identificar el bot.*\n\n` +
          `El identificador del mensaje citado no coincide con ningún bot conectado.\n\n` +
          `⚔️ _Waguri Bot MD | Rey Rufino_`
      })
    }

    const [botId, bot] = selected

    // GUARDAR EL NÚMERO REAL DEL BOT
    const primaryNumber = normalize(bot.jid)

    if (!primaryNumber) {
      return reply({
        text: '❌ No se pudo obtener el número del bot seleccionado.'
      })
    }

    const current = normalize(db.getPrimary(from))

    if (current === primaryNumber) {
      return reply({
        text: '⚠️ Este bot ya es el primario del grupo.'
      })
    }

    db.setPrimary(from, primaryNumber)

    await react('✅')

    return reply({
      text:
        `✅ *BOT PRIMARIO ESTABLECIDO*\n\n` +
        `🤖 *${bot.label || botId}*\n` +
        `📱 ${primaryNumber}\n\n` +
        `Este bot será el único autorizado para responder en el grupo.\n` +
        `Los demás bots permanecerán conectados, pero no responderán.\n\n` +
        `⚔️ _Waguri Bot MD | Rey Rufino_`
    })
  }
}