import { db } from '../../database/db.js'

function cleanJid(jid = '') {
  if (!jid) return ''

  const atIndex = jid.lastIndexOf('@')

  if (atIndex === -1) return jid.split(':')[0]

  const userPart = jid.slice(0, atIndex).split(':')[0]
  const domainPart = jid.slice(atIndex + 1)

  return `${userPart}@${domainPart}`
}

function getBalance(value) {
  const number = Number(value)

  return Number.isFinite(number) ? number : 0
}

function getUserData(user) {
  let data = user

  // Por si los datos vienen directamente como JSON
  if (typeof user.data === 'string') {
    try {
      data = JSON.parse(user.data)
    } catch {
      data = user
    }
  }

  return {
    bolsillo: getBalance(data.bolsillo ?? user.bolsillo),
    banco: getBalance(data.banco ?? user.banco)
  }
}

function normalizeName(name) {
  if (!name || typeof name !== 'string') return ''

  return name.trim()
}

export default {
  name: ['top', 'ranking', 'leaderboard', 'lb'],

  description: 'Muestra el ranking de usuarios con más WaguriCoins en el grupo',

  category: 'economy',

  ownerOnly: false,

  async run({ sock, from, reply, react }) {
    try {
      // Obtener participantes del grupo
      const metadata = await sock.groupMetadata(from)

      const participants = metadata.participants || []

      // Crear un mapa de nombres
      const names = new Map()

      for (const participant of participants) {
        const name =
          normalizeName(participant.name) ||
          normalizeName(participant.notify) ||
          normalizeName(participant.verifiedName)

        if (name) {
          names.set(cleanJid(participant.id), name)
        }

        // Compatibilidad con cuentas que utilizan LID
        if (participant.phoneNumber && name) {
          names.set(cleanJid(participant.phoneNumber), name)
        }
      }

      // Obtener contactos disponibles
      const contacts = sock.store?.contacts || sock.contacts || {}

      for (const [jid, contact] of Object.entries(contacts)) {
        const name =
          normalizeName(contact.name) ||
          normalizeName(contact.notify) ||
          normalizeName(contact.verifiedName)

        if (name && !names.has(cleanJid(jid))) {
          names.set(cleanJid(jid), name)
        }
      }

      // Obtener todos los usuarios de la base de datos
      const allUsers = db.getAllUsers()

      if (!allUsers || allUsers.length === 0) {
        return await reply({
          text: '📊 *Ranking de WaguriCoins*\n\nNo hay datos de usuarios todavía.'
        })
      }

      // Construir ranking
      const ranking = allUsers
        .map(user => {
          const jid = cleanJid(user.jid || user.id)

          const { bolsillo, banco } = getUserData(user)

          return {
            jid,
            bolsillo,
            banco,
            total: bolsillo + banco
          }
        })

        // Solo usuarios del grupo
        .filter(user => {
          return (
            participants.some(p => {
              return (
                cleanJid(p.id) === user.jid ||
                cleanJid(p.phoneNumber) === user.jid
              )
            }) &&
            user.total > 0
          )
        })

        .sort((a, b) => b.total - a.total)

        .slice(0, 10)

      if (ranking.length === 0) {
        return await reply({
          text:
            '📊 *Ranking de WaguriCoins*\n\n' +
            'Nadie tiene monedas todavía.\n\n' +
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
      texto += '╭━━━━━━━━━━━━━━━━━━╮\n'
      texto += `│ 👥 Grupo: ${metadata.subject}\n`
      texto += `│ 📊 Usuarios: ${ranking.length}\n`
      texto += '╰━━━━━━━━━━━━━━━━━━╯\n\n'

      for (let i = 0; i < ranking.length; i++) {
        const user = ranking[i]

        const posicion = medallas[i]

        // Buscar nombre real
        let nombre = names.get(user.jid)

        // Intentar obtenerlo mediante getName si está disponible
        if (!nombre && typeof sock.getName === 'function') {
          try {
            nombre = normalizeName(sock.getName(user.jid))
          } catch {}
        }

        // Último recurso
        nombre = nombre || 'Usuario desconocido'

        texto += `${posicion} *${nombre}*\n`
        texto += `   💰 *${user.total.toLocaleString('es-ES')}* WaguriCoins\n`
        texto += `   👜 Bolsillo: ${user.bolsillo.toLocaleString('es-ES')}\n`
        texto += `   🏦 Banco: ${user.banco.toLocaleString('es-ES')}\n\n`
      }

      texto += '━━━━━━━━━━━━━━━━━━\n'
      texto += '✨ _Waguri Bot MD | Rey Rufino_'

      if (react) await react('🏆')

      // Mantener las menciones de WhatsApp
      const mentions = ranking
        .map(user => user.jid)
        .filter(jid => jid.includes('@'))

      await reply({
        text: texto,
        mentions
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