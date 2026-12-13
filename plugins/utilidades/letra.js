import axios from 'axios'

export default {
  name: ['lyrics', 'letra'],
  description: 'Busca la letra de una canción',
  category: 'tools',
  ownerOnly: false,

  async run({ sock, from, msg, text, reply, react }) {
    try {
      if (!text) {
        return reply({
          text: '🎵 Escribe el nombre de la canción, ej: .lyrics Another Love Tom Odell'
        })
      }

      await react('🎵')

      const res = await axios.get(
        'https://starapi-mocha.vercel.app/search/lirycs',
        {
          params: {
            q: text,
            apikey: 'star-2a5504bb0c0466eaf4980e5879a3757d'
          },
          timeout: 15000
        }
      )

      const body = res.data
      const song = body?.result

      if (!body?.status || !song?.lyrics) {
        await react('❌')

        return reply({
          text: `❌ No encontré la letra de *${text}*`
        })
      }

      const header =
        `🎼 *${song.title || 'Desconocido'}*\n` +
        `🎤 *Artista:* ${song.artist || 'Desconocido'}\n` +
        `💿 *Álbum:* ${song.album || 'Desconocido'}\n\n`

      const full = header + song.lyrics

      if (full.length > 4000) {
        const chunks = full.match(/[\s\S]{1,4000}/g)

        for (const chunk of chunks) {
          await reply({ text: chunk })
        }
      } else {
        await reply({ text: full })
      }

      await react('✅')

    } catch (error) {
      await react('❌')

      await reply({
        text: `❌ Error: ${
          error.response?.data?.error ||
          error.message
        }`
      })

      console.error('Error en lyrics:', error)
    }
  }
}