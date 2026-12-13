import { db } from '../../database/db.js'

const COOLDOWN = 5 * 60 * 1000 // 5 minutos
const PROBABILIDAD_EXITO = 0.45 // 45% de éxito

const CRIMENES_EXITOSOS = [
  "🏦 Robaste una tienda de barrio y conseguiste un botín fresco de",
  "💻 Hackeaste los cajeros automáticos del centro y obtuviste",
  "🚗 Hiciste una movida chueca con autos clandestinos y ganaste",
  "💎 Le robaste la cartera a un turista despistado y encontraste",
  "🏪 Asaltaste una pequeña tienda durante el cierre y conseguiste",
  "🎰 Ganaste una apuesta clandestina y te llevaste",
  "💰 Encontraste una caja fuerte abandonada con",
  "🛵 Vendiste un objeto misterioso en el mercado negro y ganaste",
  "📦 Recuperaste un paquete perdido que contenía",
  "🤑 Estafaste a un millonario despistado y conseguiste",
  "🏧 Encontraste un cajero olvidado con una recompensa de",
  "💼 Robaste un maletín lleno de dinero y obtuviste",
  "🚕 Hiciste un negocio sospechoso con un desconocido y ganaste",
  "🎭 Organizaste una operación secreta y conseguiste",
  "💍 Vendiste unas joyas misteriosas y recibiste",
  "🏴‍☠️ Encontraste un tesoro escondido que contenía",
  "🧳 Recuperaste una maleta perdida con",
  "💸 Cobraste una deuda pendiente de un personaje peligroso y recibiste",
  "🎯 Completaste un encargo secreto y ganaste",
  "🏚️ Descubriste dinero escondido en un edificio abandonado y encontraste",
  "📱 Vendiste un teléfono de colección y conseguiste",
  "🚚 Hiciste una entrega misteriosa y recibiste",
  "🎲 Tuviste una suerte increíble en una partida clandestina y ganaste",
  "🪙 Encontraste una bolsa llena de monedas y conseguiste",
  "🕶️ Completaste una misión secreta para un cliente misterioso y cobraste",
  "💵 Encontraste una cartera olvidada con",
  "🎁 Vendiste una misteriosa caja de colección y ganaste",
  "🏆 Ganaste un torneo clandestino y recibiste",
  "🚀 Cerraste un trato secreto con un empresario sospechoso y obtuviste",
  "🧤 Recuperaste un objeto valioso y recibiste una recompensa de"
]

const CRIMENES_FALLIDOS = [
  "🚨 ¡Te delató tu cómplice! La policía te atrapó y tuviste que pagar una fianza de",
  "💥 Activaste la alarma silenciosa de una joyería y escapaste por poco dejando una multa de",
  "🏃‍♂️ Tropezaste con una maceta huyendo de la escena y perdiste",
  "👮‍♂️ Un policía encubierto te descubrió y te impuso una multa de",
  "🚔 La policía reconoció tu rostro y te cobró una multa de",
  "📸 Una cámara de seguridad grabó todo y terminaste pagando",
  "🐕 Un perro policía arruinó tus planes y perdiste",
  "🚧 Tu plan salió mal y acabaste pagando",
  "😵 Te confundiste de objetivo y tuviste que pagar",
  "🚨 Una alarma comenzó a sonar y la operación terminó costándote",
  "👀 Un testigo te reconoció y terminaste perdiendo",
  "🚓 Tu vehículo fue identificado y recibiste una multa de",
  "💸 Tu cómplice desapareció con el dinero y perdiste",
  "🤦‍♂️ Olvidaste tu propia coartada y terminaste pagando",
  "📱 Dejaste tu teléfono en la escena y te costó",
  "🕵️‍♂️ Un detective descubrió tu identidad y te impuso",
  "🏃 Tuviste que abandonar el botín durante la huida y perdiste",
  "💥 Tu plan maestro fracasó estrepitosamente y te costó",
  "🚔 La patrulla apareció inesperadamente y te impuso una sanción de",
  "😬 Un vecino curioso arruinó tu operación y perdiste",
  "🎭 Tu disfraz no convenció a nadie y terminaste pagando",
  "📢 Alguien reconoció tu voz y alertó a las autoridades. Perdiste",
  "🧾 Olvidaste pagar una deuda peligrosa y te cobraron",
  "🚪 Te quedaste encerrado durante la operación y terminaste pagando",
  "🛑 Tu plan fue cancelado por una intervención policial y perdiste",
  "💀 Tu mala suerte apareció en el peor momento y te costó",
  "🔍 Dejaste demasiadas pistas y recibiste una sanción de",
  "🤡 Tu cómplice arruinó toda la operación y terminaste pagando",
  "🚨 Una operación policial frustró tus planes y perdiste",
  "😱 Te equivocaste de persona y tuviste que pagar"
]

function randomEntre(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min
}

function elegir(array) {
  return array[Math.floor(Math.random() * array.length)]
}

export default {
  name: ['crime', 'crimen'],
  description: 'Comete un crimen callejero para ganar (o perder) WaguriCoins',
  category: 'economy',
  ownerOnly: false,

  async run({ sender, reply, react }) {
    try {
      const eco = db.getEco(sender)
      const ahora = Date.now()

      const tiempoRestante = COOLDOWN - (ahora - (eco.lastCrime || 0))

      if (tiempoRestante > 0) {
        const mins = Math.floor(tiempoRestante / 60000)
        const segs = Math.floor((tiempoRestante % 60000) / 1000)

        return await reply({
          text: `⏳ La policía sigue patrullando tu zona.\n\n> Vuelve a intentarlo en *${mins}m ${segs}s*`
        })
      }

      if (react) await react('🦹')

      const exito = Math.random() < PROBABILIDAD_EXITO

      if (exito) {
        const ganado = randomEntre(300, 1200)
        const nuevoBolsillo = (eco.bolsillo || 0) + ganado

        db.setEco(sender, {
          bolsillo: nuevoBolsillo,
          lastCrime: ahora
        })

        if (react) await react('💰')

        await reply({
          text:
            `🦹 *¡CRIMEN EXITOSO!*\n\n` +
            `${elegir(CRIMENES_EXITOSOS)} *${ganado}* WaguriCoins\n\n` +
            `👜 Bolsillo actual: *${nuevoBolsillo}* WaguriCoins`
        })

      } else {
        const multa = randomEntre(200, 700)
        const multaReal = Math.min(multa, eco.bolsillo || 0)
        const nuevoBolsillo = Math.max(0, (eco.bolsillo || 0) - multaReal)

        db.setEco(sender, {
          bolsillo: nuevoBolsillo,
          lastCrime: ahora
        })

        if (react) await react('🚨')

        await reply({
          text:
            `🚨 *¡TE ATRAPARON!*\n\n` +
            `${elegir(CRIMENES_FALLIDOS)} *${multaReal}* WaguriCoins\n\n` +
            `👜 Bolsillo actual: *${nuevoBolsillo}* WaguriCoins`
        })
      }

    } catch (error) {
      console.error('Error en crime:', error)

      if (react) await react('❌')

      await reply({
        text: `❌ Ocurrió un error: ${error.message}`
      })
    }
  }
}