import { db } from '../../database/db.js'
import { companies, COMPANY_TYPES } from '../../database/companies.js'

const format = number =>
  Number(number || 0).toLocaleString('es-ES')

const TYPES = {
  cafeteria: 'cafeteria',
  restaurante: 'restaurant',
  restaurant: 'restaurant',
  supermercado: 'supermarket',
  supermarket: 'supermarket',
  hotel: 'hotel',
  fabrica: 'factory',
  fábrica: 'factory',
  factory: 'factory',
  banco: 'bank',
  bank: 'bank'
}

const LEVELS = [
  '🏚️ Pequeño negocio',
  '🏪 Negocio establecido',
  '🏢 Empresa reconocida',
  '🏬 Gran corporación',
  '👑 Multinacional'
]

function getMention(msg) {
  return (
    msg?.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0] ||
    msg?.message?.extendedTextMessage?.contextInfo?.participant ||
    null
  )
}

export default {
  name: ['empresa', 'business', 'negocio'],

  description: 'Sistema empresarial de Waguri Bot MD',

  category: 'economy',

  ownerOnly: false,

  async run({ sender, args = [], msg, reply, react }) {
    try {
      const action = String(args[0] || '').toLowerCase()

      // =====================================
      // CONSULTAR EMPRESA
      // =====================================

      if (!action) {
        const company = companies.getByOwner(sender)

        if (!company) {
          return await reply({
            text:
              '🏢 *SISTEMA EMPRESARIAL*\n\n' +
              'Todavía no tienes una empresa.\n\n' +
              'Usa *.empresa crear <tipo> <nombre>* para comenzar.\n\n' +
              '📋 *Tipos disponibles:*\n' +
              Object.entries(COMPANY_TYPES).map(([key, type]) =>
                `• ${type.name}: ${format(type.investment)} WC`
              ).join('\n')
          })
        }

        const type = COMPANY_TYPES[company.type]
        const empleados = companies.getEmployees(sender)

        const texto =
          `🏢 *${company.name.toUpperCase()}*\n` +
          '━━━━━━━━━━━━━━━━━━━━\n\n' +
          `👑 Propietario: @${sender.split('@')[0]}\n` +
          `🏭 Tipo: ${type.name}\n` +
          `⭐ Nivel: ${company.level}/5\n` +
          `📈 Categoría: ${LEVELS[company.level - 1]}\n\n` +
          `💰 Capital: ${format(company.capital)} WC\n` +
          `💵 Beneficios pendientes: ${format(company.balance)} WC\n` +
          `👥 Empleados: ${empleados.length}\n` +
          `📊 Producción base: ${format(type.income * company.level)} WC/h\n\n` +
          '━━━━━━━━━━━━━━━━━━━━\n' +
          '✨ _Waguri Bot MD | Rey Rufino_'

        return await reply({
          text: texto,
          mentions: [sender]
        })
      }

      // =====================================
      // CREAR EMPRESA
      // =====================================

      if (action === 'crear') {
        const typeKey = TYPES[String(args[1] || '').toLowerCase()]
        const name = args.slice(2).join(' ').trim()

        if (!typeKey || !name) {
          return await reply({
            text:
              '🏢 *CREAR EMPRESA*\n\n' +
              'Uso: *.empresa crear <tipo> <nombre>*\n\n' +
              '*Tipos disponibles:*\n\n' +
              Object.entries(COMPANY_TYPES).map(([key, type]) =>
                `• ${key} — ${type.name}\n  💰 ${format(type.investment)} WC`
              ).join('\n\n')
          })
        }

        const type = COMPANY_TYPES[typeKey]
        const user = db.getEco(sender)

        if (user.bolsillo < type.investment) {
          return await reply({
            text:
              '❌ *Fondos insuficientes*\n\n' +
              `Necesitas: ${format(type.investment)} WC\n` +
              `Tu bolsillo: ${format(user.bolsillo)} WC\n` +
              `Te faltan: ${format(type.investment - user.bolsillo)} WC`
          })
        }

        const company = companies.create(
          sender,
          name,
          typeKey
        )

        db.setEco(sender, {
          bolsillo: user.bolsillo - type.investment
        })

        if (react) await react('🏢')

        return await reply({
          text:
            '🎉 *¡EMPRESA CREADA EXITOSAMENTE!*\n\n' +
            `🏢 Nombre: *${company.name}*\n` +
            `🏭 Tipo: ${type.name}\n` +
            `💰 Inversión: ${format(type.investment)} WC\n` +
            `⭐ Nivel: 1\n\n` +
            '📈 Tu empresa comenzará a generar beneficios automáticamente.\n\n' +
            'Usa *.empresa* para consultar su estado.\n\n' +
            '✨ _Waguri Bot MD | Rey Rufino_'
        })
      }

      // =====================================
      // COBRAR BENEFICIOS
      // =====================================

      if (action === 'cobrar') {
        const amount = companies.collect(sender)

        db.updateBalance(sender, amount)

        if (react) await react('💰')

        return await reply({
          text:
            '💰 *BENEFICIOS RECAUDADOS*\n\n' +
            `🏢 Empresa: ${companies.getByOwner(sender).name}\n` +
            `💵 Beneficios: +${format(amount)} WC\n\n` +
            '✅ El dinero ha sido transferido a tu bolsillo.'
        })
      }

      // =====================================
      // MEJORAR EMPRESA
      // =====================================

      if (action === 'mejorar') {
        const company = companies.upgrade(sender)

        if (react) await react('⭐')

        return await reply({
          text:
            '⭐ *¡EMPRESA MEJORADA!*\n\n' +
            `🏢 Empresa: ${company.name}\n` +
            `📈 Nuevo nivel: ${company.level}/5\n` +
            `🏆 Categoría: ${LEVELS[company.level - 1]}\n` +
            `💰 Capital restante: ${format(company.capital)} WC\n\n` +
            '✨ Tu empresa ahora genera más beneficios por hora.'
        })
      }

      // =====================================
      // CONTRATAR EMPLEADO
      // =====================================

      if (action === 'contratar') {
        const employee = getMention(msg)
        const salary = Number(args[1] || 0)

        if (!employee) {
          return await reply({
            text: '❌ Debes mencionar al usuario que deseas contratar.'
          })
        }

        if (!Number.isSafeInteger(salary) || salary < 0) {
          return await reply({
            text: '❌ El salario debe ser un número entero positivo o cero.'
          })
        }

        companies.hire(sender, employee, salary)

        if (react) await react('👔')

        return await reply({
          text:
            '👔 *NUEVO EMPLEADO CONTRATADO*\n\n' +
            `👤 Empleado: @${employee.split('@')[0]}\n` +
            `💰 Salario acordado: ${format(salary)} WC\n\n` +
            '🎉 El trabajador se ha incorporado a tu empresa.',
          mentions: [employee]
        })
      }

      // =====================================
      // DESPEDIR EMPLEADO
      // =====================================

      if (action === 'despedir') {
        const employee = getMention(msg)

        if (!employee) {
          return await reply({
            text: '❌ Debes mencionar al empleado que deseas despedir.'
          })
        }

        companies.fire(sender, employee)

        if (react) await react('📤')

        return await reply({
          text:
            '📤 *EMPLEADO DESPEDIDO*\n\n' +
            `👤 Usuario: @${employee.split('@')[0]}\n\n` +
            'El empleado ya no pertenece a tu empresa.',
          mentions: [employee]
        })
      }

      // =====================================
      // LISTAR EMPLEADOS
      // =====================================

      if (action === 'empleados') {
        const company = companies.getByOwner(sender)

        if (!company) {
          throw new Error('No tienes ninguna empresa.')
        }

        const employees = companies.getEmployees(sender)

        if (!employees.length) {
          return await reply({
            text:
              `🏢 *${company.name}*\n\n` +
              '👥 Tu empresa todavía no tiene empleados.'
          })
        }

        const texto = employees.map((employee, index) =>
          `${index + 1}. @${employee.jid.split('@')[0]}\n` +
          `   💰 Salario: ${format(employee.salary)} WC`
        ).join('\n\n')

        return await reply({
          text:
            `👥 *EMPLEADOS DE ${company.name.toUpperCase()}*\n\n` +
            texto,
          mentions: employees.map(e => e.jid)
        })
      }

      // =====================================
      // VENDER EMPRESA
      // =====================================

      if (action === 'vender') {
        const company = companies.getByOwner(sender)

        if (!company) {
          throw new Error('No tienes ninguna empresa.')
        }

        const amount = companies.sell(sender)

        db.updateBalance(sender, amount)

        if (react) await react('💸')

        return await reply({
          text:
            '💸 *EMPRESA VENDIDA*\n\n' +
            `🏢 Empresa: ${company.name}\n` +
            `💰 Valor recibido: ${format(amount)} WC\n\n` +
            'Tu empresa ha sido eliminada y el dinero transferido a tu bolsillo.'
        })
      }

      // =====================================
      // RANKING EMPRESARIAL
      // =====================================

      if (action === 'ranking') {
        const ranking = companies.getAll().slice(0, 10)

        if (!ranking.length) {
          return await reply({
            text: '🏢 Todavía no existen empresas registradas.'
          })
        }

        const texto = ranking.map((company, index) => {
          const medal = ['🥇', '🥈', '🥉'][index] || '🏅'

          return (
            `${medal} *${company.name}*\n` +
            `   👑 Propietario: @${company.owner}\n` +
            `   ⭐ Nivel: ${company.level}/5\n` +
            `   💰 Patrimonio: ${format(company.capital + company.balance)} WC`
          )
        }).join('\n\n')

        return await reply({
          text:
            '🏆 *RANKING EMPRESARIAL*\n' +
            '━━━━━━━━━━━━━━━━━━━━\n\n' +
            texto +
            '\n\n✨ _Waguri Bot MD | Rey Rufino_',
          mentions: ranking.map(company => company.owner)
        })
      }

      // =====================================
      // AYUDA
      // =====================================

      return await reply({
        text:
          '🏢 *COMANDOS EMPRESARIALES*\n\n' +
          '• *.empresa*\n' +
          '• *.empresa crear <tipo> <nombre>*\n' +
          '• *.empresa cobrar*\n' +
          '• *.empresa mejorar*\n' +
          '• *.empresa contratar @usuario <salario>*\n' +
          '• *.empresa despedir @usuario*\n' +
          '• *.empresa empleados*\n' +
          '• *.empresa vender*\n' +
          '• *.empresa ranking*\n\n' +
          '✨ _Waguri Bot MD | Rey Rufino_'
      })

    } catch (error) {
      console.error('[EMPRESA]', error)

      if (react) await react('❌')

      return await reply({
        text: `❌ *Error empresarial:*\n${error.message}`
      })
    }
  }
}