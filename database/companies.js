import Database from 'better-sqlite3'
import { fileURLToPath } from 'url'
import path from 'path'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DB_PATH = path.join(__dirname, 'yuta.sqlite')

const database = new Database(DB_PATH)

database.pragma('journal_mode = WAL')
database.pragma('synchronous = FULL')
database.pragma('busy_timeout = 10000')
database.pragma('foreign_keys = ON')

// =====================================
// TABLAS EMPRESARIALES
// =====================================

database.exec(`
  CREATE TABLE IF NOT EXISTS companies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    type TEXT NOT NULL,
    level INTEGER DEFAULT 1,
    capital INTEGER DEFAULT 0,
    balance INTEGER DEFAULT 0,
    last_accrual INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS company_employees (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL,
    jid TEXT NOT NULL,
    salary INTEGER DEFAULT 0,
    hired_at INTEGER NOT NULL,

    UNIQUE(company_id, jid),

    FOREIGN KEY(company_id)
      REFERENCES companies(id)
      ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_company_owner
  ON companies(owner);

  CREATE INDEX IF NOT EXISTS idx_company_employees
  ON company_employees(company_id);
`)

// =====================================
// CONFIGURACIÓN DE EMPRESAS
// =====================================

export const COMPANY_TYPES = {
  cafeteria: {
    name: 'Cafetería',
    investment: 15000,
    income: 500
  },

  restaurant: {
    name: 'Restaurante',
    investment: 30000,
    income: 1000
  },

  supermarket: {
    name: 'Supermercado',
    investment: 50000,
    income: 1800
  },

  hotel: {
    name: 'Hotel',
    investment: 100000,
    income: 4000
  },

  factory: {
    name: 'Fábrica',
    investment: 200000,
    income: 9000
  },

  bank: {
    name: 'Banco',
    investment: 500000,
    income: 25000
  }
}

const HOUR = 60 * 60 * 1000

// =====================================
// CONSULTAS
// =====================================

const statements = {
  getByOwner: database.prepare(`
    SELECT * FROM companies
    WHERE owner = ?
  `),

  getById: database.prepare(`
    SELECT * FROM companies
    WHERE id = ?
  `),

  getByName: database.prepare(`
    SELECT * FROM companies
    WHERE name = ?
  `),

  getAll: database.prepare(`
    SELECT * FROM companies
    ORDER BY capital + balance DESC
  `),

  create: database.prepare(`
    INSERT INTO companies (
      owner,
      name,
      type,
      level,
      capital,
      balance,
      last_accrual,
      created_at
    )
    VALUES (?, ?, ?, 1, ?, 0, ?, ?)
  `),

  update: database.prepare(`
    UPDATE companies
    SET balance = ?,
        capital = ?,
        level = ?,
        last_accrual = ?
    WHERE id = ?
  `),

  delete: database.prepare(`
    DELETE FROM companies
    WHERE id = ?
  `),

  employees: database.prepare(`
    SELECT * FROM company_employees
    WHERE company_id = ?
  `),

  employee: database.prepare(`
    SELECT * FROM company_employees
    WHERE company_id = ? AND jid = ?
  `),

  hire: database.prepare(`
    INSERT INTO company_employees (
      company_id,
      jid,
      salary,
      hired_at
    )
    VALUES (?, ?, ?, ?)
  `),

  fire: database.prepare(`
    DELETE FROM company_employees
    WHERE company_id = ? AND jid = ?
  `)
}

// =====================================
// NORMALIZACIÓN
// =====================================

function normalizeJid(jid = '') {
  return String(jid)
    .split('@')[0]
    .split(':')[0]
}

// =====================================
// CÁLCULO DE BENEFICIOS
// =====================================

function calculateIncome(company, now = Date.now()) {
  const type = COMPANY_TYPES[company.type]

  if (!type) return 0

  const elapsed = Math.max(
    0,
    now - company.last_accrual
  )

  const hours = Math.floor(elapsed / HOUR)

  if (hours <= 0) return 0

  const levelMultiplier = company.level

  return hours * type.income * levelMultiplier
}

// =====================================
// ACTUALIZAR BENEFICIOS
// =====================================

function updateAccrual(company) {
  const now = Date.now()

  const income = calculateIncome(company, now)

  if (income <= 0) return company

  const updated = {
    ...company,
    balance: company.balance + income,
    last_accrual: company.last_accrual +
      Math.floor((now - company.last_accrual) / HOUR) * HOUR
  }

  statements.update.run(
    updated.balance,
    updated.capital,
    updated.level,
    updated.last_accrual,
    updated.id
  )

  return updated
}

// =====================================
// API EMPRESARIAL
// =====================================

export const companies = {

  // CREAR EMPRESA

  create(owner, name, type) {
    owner = normalizeJid(owner)

    name = String(name || '').trim()

    if (!owner || !name) {
      throw new Error('Faltan datos para crear la empresa.')
    }

    if (name.length < 3 || name.length > 30) {
      throw new Error('El nombre debe tener entre 3 y 30 caracteres.')
    }

    const business = COMPANY_TYPES[type]

    if (!business) {
      throw new Error('Tipo de empresa inválido.')
    }

    if (statements.getByOwner.get(owner)) {
      throw new Error('Ya tienes una empresa.')
    }

    if (statements.getByName.get(name)) {
      throw new Error('Ese nombre empresarial ya está ocupado.')
    }

    const now = Date.now()

    const result = statements.create.run(
      owner,
      name,
      type,
      business.investment,
      now,
      now
    )

    return statements.getById.get(result.lastInsertRowid)
  },

  // BUSCAR EMPRESA

  getByOwner(owner) {
    const company = statements.getByOwner.get(
      normalizeJid(owner)
    )

    if (!company) return null

    return updateAccrual(company)
  },

  getById(id) {
    const company = statements.getById.get(id)

    if (!company) return null

    return updateAccrual(company)
  },

  getByName(name) {
    const company = statements.getByName.get(name)

    if (!company) return null

    return updateAccrual(company)
  },

  // TODAS LAS EMPRESAS

  getAll() {
    return statements.getAll.all().map(updateAccrual)
      .sort((a, b) =>
        (b.capital + b.balance) -
        (a.capital + a.balance)
      )
  },

  // COBRAR BENEFICIOS

  collect(owner) {
    const company = this.getByOwner(owner)

    if (!company) {
      throw new Error('No tienes ninguna empresa.')
    }

    const amount = company.balance

    if (amount <= 0) {
      throw new Error('Tu empresa todavía no ha generado beneficios.')
    }

    statements.update.run(
      0,
      company.capital,
      company.level,
      company.last_accrual,
      company.id
    )

    return amount
  },

  // MEJORAR EMPRESA

  upgrade(owner) {
    const company = this.getByOwner(owner)

    if (!company) {
      throw new Error('No tienes ninguna empresa.')
    }

    if (company.level >= 5) {
      throw new Error('Tu empresa ya alcanzó el nivel máximo.')
    }

    const cost = company.level * 25000

    if (company.capital < cost) {
      throw new Error(
        `Necesitas ${cost.toLocaleString()} de capital empresarial.`
      )
    }

    const updated = {
      ...company,
      capital: company.capital - cost,
      level: company.level + 1
    }

    statements.update.run(
      updated.balance,
      updated.capital,
      updated.level,
      updated.last_accrual,
      updated.id
    )

    return updated
  },

  // CONTRATAR EMPLEADO

  hire(owner, employee, salary = 0) {
    const company = this.getByOwner(owner)

    if (!company) {
      throw new Error('No tienes ninguna empresa.')
    }

    employee = normalizeJid(employee)

    if (!employee || employee === normalizeJid(owner)) {
      throw new Error('No puedes contratarte a ti mismo.')
    }

    salary = Number(salary)

    if (!Number.isSafeInteger(salary) || salary < 0) {
      throw new Error('Salario inválido.')
    }

    if (statements.employee.get(company.id, employee)) {
      throw new Error('Este usuario ya trabaja en tu empresa.')
    }

    statements.hire.run(
      company.id,
      employee,
      salary,
      Date.now()
    )

    return true
  },

  // DESPEDIR EMPLEADO

  fire(owner, employee) {
    const company = this.getByOwner(owner)

    if (!company) {
      throw new Error('No tienes ninguna empresa.')
    }

    const result = statements.fire.run(
      company.id,
      normalizeJid(employee)
    )

    if (!result.changes) {
      throw new Error('Este usuario no trabaja en tu empresa.')
    }

    return true
  },

  // LISTAR EMPLEADOS

  getEmployees(owner) {
    const company = this.getByOwner(owner)

    if (!company) return []

    return statements.employees.all(company.id)
  },

  // VENDER EMPRESA

  sell(owner) {
    const company = this.getByOwner(owner)

    if (!company) {
      throw new Error('No tienes ninguna empresa.')
    }

    const result = company.capital + company.balance

    const transaction = database.transaction(() => {
      statements.delete.run(company.id)
      return result
    })

    return transaction()
  },

  // CERRAR CONEXIÓN

  close() {
    if (database.open) {
      database.close()
    }
  }
}

console.log('🏢 Sistema empresarial conectado.')