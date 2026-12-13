import { db } from '../../database/db.js'

function normalizeJid(jid = '') {
  return String(jid)
    .split(':')[0]
    .split('@')[0]
}

function cleanName(name) {
  if (!name || typeof name !== 'string') return ''

  name = name.trim()

  // Evitar mostrar números como nombres
  if (/^\+?\d+$/.test(name)) return ''

  return name
}

function getBalance(value) {
  const number = Number(value ?? 0)

  return Number.isFinite(number) ? number : 0
}

export default {
  name: ['top', 'ranking', 'leaderboard', 'lb'],

  description: 'Muestra el ranking de usuarios con más WaguriCoins',

  category: 'economy',

  ownerOnly: false,

  async run({ sock, from, reply, react, pushName, sender }) {
    try {
      // Obtener información del grupo
      const metadata = await sock.groupMetadata(from)

      const participants = metadata.participants || []

      if (!participants.length) {
        return await reply({
          text: '❌ No se pudieron obtener los participantes del grupo.'
        })
      }

      // Mapa de participantes
      const participantMap = new Map()

      for (const participant of participants) {
        const identifiers = [
          participant.id,
          participant.phoneNumber,
          participant.lid
        ].filter(Boolean)

        for (const jid of identifiers) {
          participantMap.set(normalizeJid(jid), {
            ...participant,
            originalJid: participant.id
          })
        }
      }

      // Obtener usuarios de SQLite
      const allUsers = db.getAllUsers()

      if (!allUsers.length) {
        return await reply({
          text: '📊 *Ranking de WaguriCoins*\n\nTodavía no hay usuarios registrados.'
        })
      }

      // Construir ranking
      const ranking = allUsers
        .map(user => {
          const bolsillo = getBalance(user.bolsillo)
          const banco = getBalance(user.banco)

          return {
            jid: user.jid,
            id: normalizeJid(user.jid),
            bolsillo,
            banco,
            total: bolsillo + banco
          }
        })

        // Relacionar usuarios de SQLite con participantes
        .map(user => {
          const participant = participantMap.get(user.id)

          if (!participant) return null

          let nombre =
            cleanName(participant.name) ||
            cleanName(participant.notify) ||
            cleanName(participant.verifiedName)

          // Aprovechar el nombre del mensaje que ejecuta el comando
          if (
            user.id === normalizeJid(sender) &&
            cleanName(pushName)
          ) {
            nombre = cleanName(pushName)
          }

          return {
            ...user,
            nombre: nombre || 'Usuario de WhatsApp',
            mention: participant.originalJid
          }
        })

        .filter(user => user && user.total > 0)

        .sort((a, b) => b.total - a.total)

        .slice(0, 10)

      if (!ranking.length) {
        return await reply({
          text:
            '📊 *Ranking de WaguriCoins*\n\n' +
            'Nadie tiene monedas todavía.\n' +
            '¡Sé el primero en utilizar *.work*!'
        })
      }

      const medallas = [
        '🥇',
        '🥈',
        '🥉',
        '4️⃣',
        '5️⃣',
        '6️⃣',
        '7️⃣',
        '8️⃣',
        '9️⃣',
        '🔟'
      ]

      let texto = '🏆 *TOP 10 - WAGURICOINS* 🏆\n'
      texto += '╭━━━━━━━━━━━━━━━━━━━━╮\n'
      texto += `│ 🌸 ${metadata.subject || 'Grupo'}\n`
      texto += '╰━━━━━━━━━━━━━━━━━━━━╯\n\n'

      for (let i = 0; i < ranking.length; i++) {
        const user = ranking[i]

        texto += `${medallas[i]} *${user.nombre}*\n`
        texto += `   💰 *${user.total.toLocaleString('es-ES')}* WaguriCoins\n`
        texto += `   👜 Bolsillo: ${user.bolsillo.toLocaleString('es-ES')}\n`
        texto += `   🏦 Banco: ${user.banco.toLocaleString('es-ES')}\n\n`
      }

      texto += '━━━━━━━━━━━━━━━━━━━━\n'
      texto += '✨ _Waguri Bot MD | Rey Rufino_'

      if (react) await react('🏆')

      await reply({
        text: texto,
        mentions: ranking.map(user => user.mention)
      })

    } catch (error) {
      console.error('Error en top:', error)

      if (react) await react('❌')

      await reply({
        text: `❌ Error al obtener el ranking: ${error.message}`
      })
    }
  }
}