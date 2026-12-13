import { db } from '../../database/db.js'

function normalizeJid(jid = '') {
  return String(jid)
    .split(':')[0]
    .split('@')[0]
}

function getBalance(value) {
  const balance = Number(value ?? 0)
  return Number.isFinite(balance) ? balance : 0
}

function cleanName(name) {
  if (typeof name !== 'string') return ''

  const result = name.trim()

  if (!result || /^\+?\d+$/.test(result)) return ''

  return result
}

export default {
  name: ['top', 'ranking', 'leaderboard', 'lb'],

  description: 'Muestra el ranking de usuarios con más WaguriCoins',

  category: 'economy',

  ownerOnly: false,

  async run({ sock, from, reply, react, sender, pushName }) {
    try {
      const metadata = await sock.groupMetadata(from)

      const participants = metadata.participants || []

      // Crear índice de participantes
      const participantMap = new Map()

      for (const participant of participants) {
        const identifiers = [
          participant.id,
          participant.phoneNumber,
          participant.lid
        ].filter(Boolean)

        for (const jid of identifiers) {
          participantMap.set(normalizeJid(jid), participant)
        }
      }

      // Obtener usuarios de SQLite
      const allUsers = db.getAllUsers()

      if (!allUsers.length) {
        return reply({
          text: '📊 *Ranking de WaguriCoins*\n\nNo hay usuarios registrados.'
        })
      }

      // Preparar ranking
      const ranking = allUsers
        .map(user => {
          const bolsillo = getBalance(user.bolsillo)
          const banco = getBalance(user.banco)

          return {
            jid: user.jid,
            id: normalizeJid(user.jid),
            nombreGuardado: cleanName(user.pushName),
            bolsillo,
            banco,
            total: bolsillo + banco
          }
        })

        .map(user => {
          const participant = participantMap.get(user.id)

          if (!participant) return null

          let nombre =
            user.nombreGuardado ||
            cleanName(participant.name) ||
            cleanName(participant.notify) ||
            cleanName(participant.verifiedName)

          // Nombre del usuario que ejecuta el comando
          if (
            normalizeJid(sender) === user.id &&
            cleanName(pushName)
          ) {
            nombre = cleanName(pushName)
          }

          return {
            ...user,
            nombre: nombre || 'Nombre no disponible',
            mention: participant.id
          }
        })

        .filter(user => user && user.total > 0)

        .sort((a, b) => b.total - a.total)

        .slice(0, 10)

      if (!ranking.length) {
        return reply({
          text:
            '📊 *Ranking de WaguriCoins*\n\n' +
            'Nadie tiene monedas todavía. ¡Usa *.work*!'
        })
      }

      const medallas = [
        '🥇', '🥈', '🥉', '4️⃣', '5️⃣',
        '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'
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