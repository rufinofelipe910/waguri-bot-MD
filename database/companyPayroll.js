import { db } from './db.js'

/* =====================================
   WAGURI COMPANY PAYROLL 👑
   Sistema de nóminas empresariales
   ===================================== */

const HOUR = 60 * 60 * 1000

const PAYROLL_INTERVAL = HOUR

const payrollDB = db.instance

payrollDB.exec(`
  CREATE TABLE IF NOT EXISTS company_payroll (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_owner TEXT NOT NULL,
    employee_jid TEXT NOT NULL,
    amount INTEGER NOT NULL,
    paid_at INTEGER NOT NULL,
    period INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_payroll_employee
  ON company_payroll(employee_jid);

  CREATE INDEX IF NOT EXISTS idx_payroll_owner
  ON company_payroll(company_owner);

  CREATE UNIQUE INDEX IF NOT EXISTS idx_payroll_unique
  ON company_payroll(company_owner, employee_jid, period);
`)

const insertPayroll = payrollDB.prepare(`
  INSERT INTO company_payroll (
    company_owner,
    employee_jid,
    amount,
    paid_at,
    period
  )
  VALUES (?, ?, ?, ?, ?)
`)

const getLastPayment = payrollDB.prepare(`
  SELECT *
  FROM company_payroll
  WHERE company_owner = ?
  AND employee_jid = ?
  ORDER BY paid_at DESC
  LIMIT 1
`)

const getHistory = payrollDB.prepare(`
  SELECT *
  FROM company_payroll
  WHERE company_owner = ?
  ORDER BY paid_at DESC
  LIMIT ?
`)

const getEmployeeHistory = payrollDB.prepare(`
  SELECT *
  FROM company_payroll
  WHERE employee_jid = ?
  ORDER BY paid_at DESC
  LIMIT ?
`)

const getTotalPaid = payrollDB.prepare(`
  SELECT COALESCE(SUM(amount), 0) AS total
  FROM company_payroll
  WHERE company_owner = ?
`)

const getPeriodPayments = payrollDB.prepare(`
  SELECT *
  FROM company_payroll
  WHERE company_owner = ?
  AND period = ?
`)

function getPeriod(timestamp = Date.now()) {
  return Math.floor(timestamp / PAYROLL_INTERVAL)
}

function validateSalary(salary) {
  return Number.isSafeInteger(salary) && salary > 0
}

export const companyPayroll = {

  // =====================================
  // CALCULAR PRÓXIMA NÓMINA
  // =====================================

  getNextPayment(owner, employee) {
    const last = getLastPayment.get(owner, employee)

    if (!last) return Date.now()

    return (last.period + 1) * PAYROLL_INTERVAL
  },

  // =====================================
  // CONSULTAR ÚLTIMO PAGO
  // =====================================

  getLastPayment(owner, employee) {
    return getLastPayment.get(owner, employee) || null
  },

  // =====================================
  // CONSULTAR HISTORIAL
  // =====================================

  getHistory(owner, limit = 20) {
    return getHistory.all(owner, limit)
  },

  getEmployeeHistory(employee, limit = 20) {
    return getEmployeeHistory.all(employee, limit)
  },

  // =====================================
  // TOTAL DE SALARIOS PAGADOS
  // =====================================

  getTotalPaid(owner) {
    return getTotalPaid.get(owner).total
  },

  // =====================================
  // PAGAR NÓMINA DE UN EMPLEADO
  // =====================================

  payEmployee(owner, employee, salary) {
    if (!validateSalary(salary)) {
      throw new Error('El salario debe ser un entero positivo.')
    }

    const now = Date.now()
    const period = getPeriod(now)

    const transaction = payrollDB.transaction(() => {
      const alreadyPaid = getPeriodPayments.all(owner, period)
        .some(payment => payment.employee_jid === employee)

      if (alreadyPaid) {
        return {
          success: false,
          reason: 'already_paid'
        }
      }

      insertPayroll.run(
        owner,
        employee,
        salary,
        now,
        period
      )

      return {
        success: true,
        amount: salary,
        employee,
        paidAt: now
      }
    })

    return transaction()
  },

  // =====================================
  // PROCESAR NÓMINA COMPLETA
  // =====================================

  processPayroll(owner, employees) {
    if (!Array.isArray(employees)) {
      throw new Error('La lista de empleados no es válida.')
    }

    const now = Date.now()
    const period = getPeriod(now)

    const transaction = payrollDB.transaction(() => {
      const paid = []
      const skipped = []

      for (const employee of employees) {
        if (!employee?.jid || !validateSalary(employee.salary)) {
          skipped.push({
            employee: employee?.jid || null,
            reason: 'invalid_data'
          })

          continue
        }

        const exists = getPeriodPayments.all(owner, period)
          .some(payment => payment.employee_jid === employee.jid)

        if (exists) {
          skipped.push({
            employee: employee.jid,
            reason: 'already_paid'
          })

          continue
        }

        insertPayroll.run(
          owner,
          employee.jid,
          employee.salary,
          now,
          period
        )

        paid.push({
          employee: employee.jid,
          amount: employee.salary
        })
      }

      return {
        success: true,
        paid,
        skipped,
        total: paid.reduce((sum, item) => sum + item.amount, 0)
      }
    })

    return transaction()
  },

  // =====================================
  // ESTADÍSTICAS
  // =====================================

  getStats(owner) {
    const total = getTotalPaid.get(owner).total
    const history = getHistory.all(owner, 100)

    return {
      totalPaid: total,
      payments: history.length,
      lastPayment: history[0] || null
    }
  }

}

export default companyPayroll