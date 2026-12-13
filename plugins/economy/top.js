import { db } from '../../database/db.js'

const POR_PAGINA = 10

function numOf(jid = '') {
  return String(jid)
    .split('@')[0]
    .split(':')[0]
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

  groupOnly: true,

  async run({ sock, from, reply, react, sender, pushName, args = [] }) {
    try {
      const metadata = await sock.groupMetadata(from)

      if (!metadata?.participants?.length) {
        return await reply({
          text: '❌ No se pudo obtener la lista de miembros del grupo.'
        })
      }

      // Índice de miembros del grupo
      const miembros = new Map()

      for (const p of metadata.participants) {
        if (!p.id) continue

        miembros.set(numOf(p.id), p.id)

        if (p.phoneNumber) {
          miembros.set(numOf(p.phoneNumber), p.id)
        }

        if (p.lid) {
          miembros.set(numOf(p.lid), p.id)
        }
      }

      // Obtener usuarios registrados
      const usuarios = db.getAllUsers()

      if (!usuarios.length) {
        return await reply({
          text: '📊 *RANKING DE WAGURICOINS*\n\nNo hay usuarios registrados.'
        })
      }

      // Evitar usuarios duplicados
      const porJid = new Map()

      for (const u of usuarios) {
        if (!u.jid) continue

        const numero = numOf(u.jid)
        const jid = miembros.get(numero)

        if (!jid) continue

        const bolsillo = getBalance(u.bolsillo)
        const banco = getBalance(u.banco)

        const total = bolsillo + banco

        if (total <= 0) continue

        const anterior = porJid.get(jid)

        if (!anterior || total > anterior.total) {
          porJid.set(jid, {
            jid,
            numero,
            bolsillo,
            banco,
            total,
            nombreGuardado: cleanName(u.pushName)
          })
        }
      }

      // Construir ranking
      const ranking = [...porJid.values()]
        .map(user => {
          const participant = metadata.participants.find(
            p => p.id === user.jid
          )

          let nombre =
            user.nombreGuardado ||
            cleanName(participant?.name) ||
            cleanName(participant?.notify) ||
            cleanName(participant?.verifiedName)

          if (
            numOf(sender) === user.numero &&
            cleanName(pushName)
          ) {
            nombre = cleanName(pushName)
          }

          // Intentar recuperar el nombre desde SQLite
          if (!nombre) {
            nombre = cleanName(db.getPushName(user.numero))
          }

          return {
            ...user,
            nombre: nombre || user.numero
          }
        })
        .sort((a, b) => b.total - a.total)

      if (!ranking.length) {
        return await reply({
          text:
            '📊 *RANKING DE WAGURICOINS*\n\n' +
            'Nadie tiene WaguriCoins registrados en este grupo. ¡Usa *.work*!'
        })
      }

      // Paginación
      const totalPaginas = Math.ceil(ranking.length / POR_PAGINA)

      const pagina = args[0] && !isNaN(parseInt(args[0]))
        ? Math.min(
            Math.max(parseInt(args[0]), 1),
            totalPaginas
          )
        : 1

      const inicio = (pagina - 1) * POR_PAGINA

      const paginaActual = ranking.slice(
        inicio,
        inicio + POR_PAGINA
      )

      const medallas = [
        '🥇', '🥈', '🥉', '4️⃣', '5️⃣',
        '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'
      ]

      let texto = '🏆 *TOP WAGURICOINS* 🏆\n'
      texto += '╭━━━━━━━━━━━━━━━━━━━━╮\n'
      texto += `│ 🌸 ${metadata.subject || 'Grupo'}\n`
      texto += `│ 👥 ${ranking.length} participantes\n`
      texto += '╰━━━━━━━━━━━━━━━━━━━━╯\n\n'

      texto += paginaActual.map((user, i) => {
        const posicion = inicio + i
        const medalla = medallas[posicion] || '🏅'

        return (
          `${medalla} *${user.nombre}*\n` +
          `   💰 Total: *${user.total.toLocaleString('es-ES')}* WaguriCoins\n` +
          `   👜 Bolsillo: ${user.bolsillo.toLocaleString('es-ES')}\n` +
          `   🏦 Banco: ${user.banco.toLocaleString('es-ES')}`
        )
      }).join('\n\n')

      texto += '\n\n━━━━━━━━━━━━━━━━━━━━\n'
      texto += `📄 Página *${pagina}* de *${totalPaginas}*\n`

      if (totalPaginas > 1) {
        texto += `➡️ Usa *.top ${pagina < totalPaginas ? pagina + 1 : 1}* para cambiar de página.\n`
      }

      texto += '\n✨ _Waguri Bot MD | Rey Rufino_'

      if (react) await react('🏆')

      return await reply({
        text: texto,
        mentions: paginaActual.map(user => user.jid)
      })

    } catch (error) {
      console.error('Error en top:', error)

      if (react) await react('❌')

      return await reply({
        text: '❌ No se pudo generar el ranking. Inténtalo nuevamente.'
      })
    }
  }
}