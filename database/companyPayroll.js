import Database from "better-sqlite3";
import { mkdirSync } from "fs";

/* ==========================================
   WAGURI COMPANY PAYROLL 👑
   Sistema de nóminas empresariales
   ========================================== */

mkdirSync("./database", { recursive: true });

const database = new Database("./database/yuta.sqlite");

database.pragma("journal_mode = WAL");
database.pragma("synchronous = FULL");
database.pragma("busy_timeout = 10000");
database.pragma("foreign_keys = ON");

const HOUR = 60 * 60 * 1000;

function normalizeJid(jid = "") {
  return String(jid).split("@")[0].split(":")[0];
}

// ==========================================
// TABLA DE HISTORIAL
// ==========================================

database.exec(`
  CREATE TABLE IF NOT EXISTS company_payroll_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL,
    employee_jid TEXT NOT NULL,
    amount INTEGER NOT NULL,
    paid_at INTEGER NOT NULL,
    period INTEGER NOT NULL,
    FOREIGN KEY(company_id)
      REFERENCES companies(id)
      ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_payroll_history_company
  ON company_payroll_history(company_id);

  CREATE INDEX IF NOT EXISTS idx_payroll_history_employee
  ON company_payroll_history(employee_jid);

  CREATE UNIQUE INDEX IF NOT EXISTS idx_payroll_history_period
  ON company_payroll_history(company_id, employee_jid, period);
`);

// ==========================================
// CONSULTAS
// ==========================================

const getCompany = database.prepare(`
  SELECT *
  FROM companies
  WHERE owner = ?
`);

const getEmployees = database.prepare(`
  SELECT *
  FROM company_employees
  WHERE company_id = ?
  ORDER BY id ASC
`);

const getPending = database.prepare(`
  SELECT *
  FROM company_payroll
  WHERE company_id = ?
  AND amount > 0
  ORDER BY id ASC
`);

const getHistory = database.prepare(`
  SELECT *
  FROM company_payroll_history
  WHERE company_id = ?
  ORDER BY paid_at DESC
  LIMIT ?
`);

const getEmployeeHistory = database.prepare(`
  SELECT *
  FROM company_payroll_history
  WHERE employee_jid = ?
  ORDER BY paid_at DESC
  LIMIT ?
`);

const getTotalPaid = database.prepare(`
  SELECT COALESCE(SUM(amount), 0) AS total
  FROM company_payroll_history
  WHERE company_id = ?
`);

const getPaidPeriod = database.prepare(`
  SELECT COALESCE(SUM(amount), 0) AS total
  FROM company_payroll_history
  WHERE company_id = ?
  AND period = ?
`);

// ==========================================
// PROCESAR NÓMINA
// ==========================================

const processPayrollTransaction = database.transaction((companyId, now) => {
  const company = database.prepare(`
    SELECT *
    FROM companies
    WHERE id = ?
  `).get(companyId);

  if (!company) {
    throw new Error("La empresa no existe.");
  }

  const employees = getEmployees.all(companyId);

  const period = Math.floor(now / HOUR);

  const paid = [];
  const skipped = [];

  let totalPaid = 0;

  const pendingPayments = getPending.all(companyId);

  for (const employee of employees) {
    const jid = normalizeJid(employee.jid);

    const salary = Math.floor(Number(employee.salary) || 0);

    if (!jid || salary <= 0) {
      skipped.push({
        employee: jid,
        reason: "invalid_salary"
      });

      continue;
    }

    const alreadyPaid = database.prepare(`
      SELECT id
      FROM company_payroll_history
      WHERE company_id = ?
      AND employee_jid = ?
      AND period = ?
    `).get(companyId, jid, period);

    if (alreadyPaid) {
      skipped.push({
        employee: jid,
        reason: "already_paid"
      });

      continue;
    }

    const pending = pendingPayments.find(
      item => normalizeJid(item.employee_jid) === jid
    );

    if (!pending || Number(pending.amount) <= 0) {
      skipped.push({
        employee: jid,
        reason: "no_pending_salary"
      });

      continue;
    }

    const amount = Math.min(
      salary,
      Math.floor(Number(pending.amount))
    );

    if (amount <= 0) continue;

    const userRow = database.prepare(`
      SELECT data
      FROM users
      WHERE jid = ?
    `).get(jid);

    if (!userRow) {
      skipped.push({
        employee: jid,
        reason: "user_not_found"
      });

      continue;
    }

    let user;

    try {
      user = JSON.parse(userRow.data || "{}");
    } catch {
      skipped.push({
        employee: jid,
        reason: "invalid_user_data"
      });

      continue;
    }

    user.bolsillo = Math.max(
      0,
      Number(user.bolsillo) || 0
    ) + amount;

    database.prepare(`
      UPDATE users
      SET data = ?
      WHERE jid = ?
    `).run(JSON.stringify(user), jid);

    database.prepare(`
      UPDATE company_payroll
      SET amount = amount - ?
      WHERE id = ?
    `).run(amount, pending.id);

    database.prepare(`
      DELETE FROM company_payroll
      WHERE id = ?
      AND amount <= 0
    `).run(pending.id);

    database.prepare(`
      INSERT INTO company_payroll_history (
        company_id,
        employee_jid,
        amount,
        paid_at,
        period
      )
      VALUES (?, ?, ?, ?, ?)
    `).run(
      companyId,
      jid,
      amount,
      now,
      period
    );

    paid.push({
      employee: jid,
      amount
    });

    totalPaid += amount;
  }

  return {
    success: true,
    company: company.name,
    paid,
    skipped,
    totalPaid,
    employeesPaid: paid.length,
    period
  };
});

// ==========================================
// API PÚBLICA
// ==========================================

export const companyPayroll = {

  // Consultar nóminas pendientes.
  getPending(owner) {
    const company = getCompany.get(normalizeJid(owner));

    if (!company) return [];

    return getPending.all(company.id);
  },

  // Consultar empleados.
  getEmployees(owner) {
    const company = getCompany.get(normalizeJid(owner));

    if (!company) return [];

    return getEmployees.all(company.id);
  },

  // Procesar nóminas de una empresa.
  process(owner) {
    const company = getCompany.get(normalizeJid(owner));

    if (!company) {
      throw new Error("No tienes ninguna empresa.");
    }

    return processPayrollTransaction(
      company.id,
      Date.now()
    );
  },

  // Procesar todas las empresas.
  processAll() {
    const companies = database.prepare(`
      SELECT id, owner, name
      FROM companies
      ORDER BY id ASC
    `).all();

    const results = [];

    for (const company of companies) {
      try {
        results.push({
          owner: company.owner,
          ...processPayrollTransaction(
            company.id,
            Date.now()
          )
        });
      } catch (error) {
        results.push({
          owner: company.owner,
          success: false,
          error: error.message
        });
      }
    }

    return results;
  },

  // Historial empresarial.
  getHistory(owner, limit = 20) {
    const company = getCompany.get(normalizeJid(owner));

    if (!company) return [];

    return getHistory.all(
      company.id,
      Math.max(1, Math.min(100, Number(limit) || 20))
    );
  },

  // Historial individual.
  getEmployeeHistory(employee, limit = 20) {
    return getEmployeeHistory.all(
      normalizeJid(employee),
      Math.max(1, Math.min(100, Number(limit) || 20))
    );
  },

  // Total pagado.
  getTotalPaid(owner) {
    const company = getCompany.get(normalizeJid(owner));

    if (!company) return 0;

    return getTotalPaid.get(company.id).total;
  },

  // Estadísticas.
  getStats(owner) {
    const company = getCompany.get(normalizeJid(owner));

    if (!company) {
      throw new Error("No tienes ninguna empresa.");
    }

    const pending = getPending.all(company.id);

    const history = getHistory.all(company.id, 100);

    return {
      company: company.name,
      employees: getEmployees.all(company.id).length,
      pendingPayments: pending.length,
      pendingAmount: pending.reduce(
        (sum, item) => sum + Number(item.amount || 0),
        0
      ),
      totalPaid: getTotalPaid.get(company.id).total,
      recentPayments: history
    };
  },

  // Consultar intervalo de nómina.
  getInterval() {
    return HOUR;
  }

};

export default companyPayroll;