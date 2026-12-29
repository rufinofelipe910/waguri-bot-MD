import { db } from '../../database/db.js'

export default {
  name: ['delprimary', 'quitarprincipal'],
  description: 'Quita el bot primario del grupo',
  category: 'grupos',
  groupOnly: true,
  adminOnly: true,

  async run({ from, react, reply }) {

    const primary = db.getPrimary(from)

    // COMPROBAR SI EXISTE UN BOT PRIMARIO
    if (!primary) {
      return await reply({
        text:
          `⚠️ *Este grupo no tiene bot primario establecido.*\n\n` +
          `💡 Utiliza *.setprimary* para establecer uno.\n\n` +
          `⚔️ _Waguri Bot MD | Rey Rufino_`
      })
    }

    // ELIMINAR BOT PRIMARIO
    db.delPrimary(from)

    await react('🗑️')

    await reply({
      text:
        `✅ *Bot primario eliminado*\n\n` +
        `🤖 El bot *${primary}* ya no es el principal.\n\n` +
        `Todos los bots y sub-bots vuelven a estar autorizados para responder en este grupo.\n\n` +
        `⚔️ _Waguri Bot MD | Rey Rufino_`
    })
  }
}