import Database from "better-sqlite3";
import { mkdirSync } from "fs";

mkdirSync("./database", { recursive: true });

const database = new Database("./database/yuta.sqlite");

database.pragma("journal_mode = WAL");
database.pragma("synchronous = FULL");
database.pragma("busy_timeout = 10000");
database.pragma("foreign_keys = ON");

const HOUR = 60 * 60 * 1000;

export const COMPANY_TYPES = {
  cafeteria: {
    name: "Cafetería",
    investment: 15000,
    income: 500
  },

  restaurant: {
    name: "Restaurante",
    investment: 30000,
    income: 1000
  },

  supermarket: {
    name: "Supermercado",
    investment: 50000,
    income: 1800
  },

  hotel: {
    name: "Hotel",
    investment: 100000,
    income: 4000
  },

  factory: {
    name: "Fábrica",
    investment: 200000,
    income: 9000
  },

  bank: {
    name: "Banco",
    investment: 500000,
    income: 25000
  }
};

function normalizeJid(jid = "") {
  return String(jid).split("@")[0].split(":")[0];
}

function getDefaultUser() {
  return {
    role: "user",
    banned: false,
    bolsillo: 0,
    banco: 0,
    inventario: [],
    cooldowns: {},
    job: null,
    registeredAt: Date.now()
  };
}

// ======================================================
// BASE DE DATOS
// ======================================================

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

  CREATE TABLE IF NOT EXISTS company_payroll (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL,
    employee_jid TEXT NOT NULL,
    amount INTEGER NOT NULL DEFAULT 0,
    UNIQUE(company_id, employee_jid),
    FOREIGN KEY(company_id)
      REFERENCES companies(id)
      ON DELETE CASCADE
  );
`);

function addColumnIfMissing(table, column, definition) {
  const columns = database
    .prepare(`PRAGMA table_info(${table})`)
    .all();

  if (!columns.some(item => item.name === column)) {
    database.exec(
      `ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`
    );
  }
}

addColumnIfMissing("companies", "level", "INTEGER DEFAULT 1");
addColumnIfMissing("companies", "capital", "INTEGER DEFAULT 0");
addColumnIfMissing("companies", "balance", "INTEGER DEFAULT 0");
addColumnIfMissing(
  "companies",
  "last_accrual",
  "INTEGER NOT NULL DEFAULT 0"
);

// ======================================================
// USUARIOS Y DINERO
// ======================================================

function getUserRow(jid) {
  const id = normalizeJid(jid);

  let row = database
    .prepare("SELECT data FROM users WHERE jid = ?")
    .get(id);

  if (!row) {
    const user = getDefaultUser();

    database
      .prepare("INSERT INTO users (jid, data) VALUES (?, ?)")
      .run(id, JSON.stringify(user));

    return user;
  }

  try {
    return {
      ...getDefaultUser(),
      ...JSON.parse(row.data || "{}")
    };
  } catch {
    return getDefaultUser();
  }
}

function saveUser(jid, user) {
  const id = normalizeJid(jid);

  database
    .prepare(`
      INSERT INTO users (jid, data)
      VALUES (?, ?)
      ON CONFLICT(jid)
      DO UPDATE SET data = excluded.data
    `)
    .run(id, JSON.stringify(user));
}

function deposit(jid, amount) {
  amount = Math.floor(Number(amount));

  if (!Number.isFinite(amount) || amount <= 0) {
    return;
  }

  const user = getUserRow(jid);

  user.bolsillo = Math.max(0, Number(user.bolsillo) || 0) + amount;

  saveUser(jid, user);
}

function withdraw(jid, amount) {
  amount = Math.floor(Number(amount));

  if (!Number.isFinite(amount) || amount < 0) {
    throw new Error("Cantidad inválida.");
  }

  const user = getUserRow(jid);
  const wallet = Number(user.bolsillo) || 0;

  if (wallet < amount) {
    throw new Error("No tienes suficiente dinero en el bolsillo.");
  }

  user.bolsillo = wallet - amount;

  saveUser(jid, user);

  return user;
}

// ======================================================
// NÓMINAS Y BENEFICIOS AUTOMÁTICOS
// ======================================================

function accrueCompany(companyId, now = Date.now()) {
  const company = database
    .prepare("SELECT * FROM companies WHERE id = ?")
    .get(companyId);

  if (!company) return null;

  const last = Number(company.last_accrual) || now;
  const hours = Math.floor((now - last) / HOUR);

  if (hours <= 0) return company;

  const type = COMPANY_TYPES[company.type];

  if (!type) return company;

  const transaction = database.transaction(() => {
    const current = database
      .prepare("SELECT * FROM companies WHERE id = ?")
      .get(companyId);

    if (!current) return null;

    const currentLast = Number(current.last_accrual) || now;
    const elapsedHours = Math.floor((now - currentLast) / HOUR);

    if (elapsedHours <= 0) return current;

    const grossIncome =
      type.income *
      Math.max(1, Number(current.level) || 1) *
      elapsedHours;

    // Registrar salarios generados durante el período.
    const employees = database
      .prepare(`
        SELECT jid, salary
        FROM company_employees
        WHERE company_id = ?
        ORDER BY id ASC
      `)
      .all(companyId);

    const addPayroll = database.prepare(`
      INSERT INTO company_payroll (
        company_id,
        employee_jid,
        amount
      )
      VALUES (?, ?, ?)
      ON CONFLICT(company_id, employee_jid)
      DO UPDATE SET amount = amount + excluded.amount
    `);

    for (const employee of employees) {
      const salary = Math.max(
        0,
        Math.floor(Number(employee.salary) || 0)
      );

      if (salary > 0) {
        addPayroll.run(
          companyId,
          normalizeJid(employee.jid),
          salary * elapsedHours
        );
      }
    }

    // La empresa utiliza los ingresos del período
    // para pagar las nóminas pendientes.
    let available = grossIncome;

    const pendingPayroll = database
      .prepare(`
        SELECT *
        FROM company_payroll
        WHERE company_id = ?
        ORDER BY id ASC
      `)
      .all(companyId);

    for (const payroll of pendingPayroll) {
      if (available <= 0) break;

      const pending = Math.max(
        0,
        Math.floor(Number(payroll.amount) || 0)
      );

      if (pending <= 0) continue;

      const payment = Math.min(available, pending);

      deposit(payroll.employee_jid, payment);

      available -= payment;

      const remaining = pending - payment;

      if (remaining <= 0) {
        database
          .prepare("DELETE FROM company_payroll WHERE id = ?")
          .run(payroll.id);
      } else {
        database
          .prepare(`
            UPDATE company_payroll
            SET amount = ?
            WHERE id = ?
          `)
          .run(remaining, payroll.id);
      }
    }

    // Lo que sobra después de pagar salarios
    // se convierte en beneficio de la empresa.
    database
      .prepare(`
        UPDATE companies
        SET balance = balance + ?,
            last_accrual = ?
        WHERE id = ?
      `)
      .run(
        available,
        currentLast + elapsedHours * HOUR,
        companyId
      );

    return database
      .prepare("SELECT * FROM companies WHERE id = ?")
      .get(companyId);
  });

  return transaction();
}

function accrueAllCompanies() {
  const companies = database
    .prepare("SELECT id FROM companies")
    .all();

  for (const company of companies) {
    accrueCompany(company.id);
  }
}

// ======================================================
// OPERACIONES
// ======================================================

export const companies = {

  // ----------------------------------------------------
  // CREAR EMPRESA
  // ----------------------------------------------------

  create(owner, name, type) {
    owner = normalizeJid(owner);
    name = String(name || "").trim();
    type = String(type || "").toLowerCase();

    const companyType = COMPANY_TYPES[type];

    if (!name) {
      throw new Error("Debes indicar un nombre para la empresa.");
    }

    if (!companyType) {
      throw new Error("Tipo de empresa no válido.");
    }

    const transaction = database.transaction(() => {
      const exists = database
        .prepare("SELECT id FROM companies WHERE owner = ?")
        .get(owner);

      if (exists) {
        throw new Error("Ya tienes una empresa.");
      }

      const result = database
        .prepare(`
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
        `)
        .run(
          owner,
          name,
          type,
          companyType.investment,
          Date.now(),
          Date.now()
        );

      return database
        .prepare("SELECT * FROM companies WHERE id = ?")
        .get(result.lastInsertRowid);
    });

    return transaction();
  },

  // ----------------------------------------------------
  // CREAR EMPRESA DESCONTANDO EL DINERO
  // ----------------------------------------------------

  createWithWallet(owner, name, type) {
    owner = normalizeJid(owner);

    const companyType = COMPANY_TYPES[String(type).toLowerCase()];

    if (!companyType) {
      throw new Error("Tipo de empresa no válido.");
    }

    const transaction = database.transaction(() => {
      withdraw(owner, companyType.investment);

      const exists = database
        .prepare("SELECT id FROM companies WHERE owner = ?")
        .get(owner);

      if (exists) {
        throw new Error("Ya tienes una empresa.");
      }

      const result = database
        .prepare(`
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
        `)
        .run(
          owner,
          String(name).trim(),
          String(type).toLowerCase(),
          companyType.investment,
          Date.now(),
          Date.now()
        );

      return database
        .prepare("SELECT * FROM companies WHERE id = ?")
        .get(result.lastInsertRowid);
    });

    return transaction();
  },

  // ----------------------------------------------------
  // CONSULTAS
  // ----------------------------------------------------

  getByOwner(owner) {
    owner = normalizeJid(owner);

    const company = database
      .prepare("SELECT * FROM companies WHERE owner = ?")
      .get(owner);

    if (!company) return null;

    return accrueCompany(company.id);
  },

  getById(id) {
    const company = database
      .prepare("SELECT * FROM companies WHERE id = ?")
      .get(Number(id));

    if (!company) return null;

    return accrueCompany(company.id);
  },

  getByName(name) {
    const company = database
      .prepare("SELECT * FROM companies WHERE name = ?")
      .get(String(name));

    if (!company) return null;

    return accrueCompany(company.id);
  },

  getAll() {
    accrueAllCompanies();

    return database
      .prepare(`
        SELECT *
        FROM companies
        ORDER BY balance DESC
      `)
      .all();
  },

  // ----------------------------------------------------
  // COBRAR BENEFICIOS
  // ----------------------------------------------------

  collect(owner) {
    return this.collectAndDeposit(owner);
  },

  collectAndDeposit(owner) {
    owner = normalizeJid(owner);

    const transaction = database.transaction(() => {
      const company = database
        .prepare("SELECT * FROM companies WHERE owner = ?")
        .get(owner);

      if (!company) {
        throw new Error("No tienes ninguna empresa.");
      }

      accrueCompany(company.id);

      const updated = database
        .prepare("SELECT * FROM companies WHERE id = ?")
        .get(company.id);

      const amount = Math.max(
        0,
        Math.floor(Number(updated.balance) || 0)
      );

      if (amount <= 0) {
        throw new Error("Tu empresa todavía no tiene beneficios.");
      }

      database
        .prepare("UPDATE companies SET balance = 0 WHERE id = ?")
        .run(company.id);

      deposit(owner, amount);

      return amount;
    });

    return transaction();
  },

  // ----------------------------------------------------
  // MEJORAR EMPRESA
  // ----------------------------------------------------

  upgrade(owner) {
    owner = normalizeJid(owner);

    const transaction = database.transaction(() => {
      const company = database
        .prepare("SELECT * FROM companies WHERE owner = ?")
        .get(owner);

      if (!company) {
        throw new Error("No tienes ninguna empresa.");
      }

      accrueCompany(company.id);

      const current = database
        .prepare("SELECT * FROM companies WHERE id = ?")
        .get(company.id);

      const level = Number(current.level) || 1;
      const price = level * 25000;

      withdraw(owner, price);

      database
        .prepare(`
          UPDATE companies
          SET level = level + 1,
              capital = capital + ?
          WHERE id = ?
        `)
        .run(price, company.id);

      return {
        ...database
          .prepare("SELECT * FROM companies WHERE id = ?")
          .get(company.id),
        price
      };
    });

    return transaction();
  },

  // ----------------------------------------------------
  // CONTRATAR EMPLEADO
  // ----------------------------------------------------

  hire(owner, employee, salary = 0) {
    owner = normalizeJid(owner);
    employee = normalizeJid(employee);

    salary = Math.floor(Number(salary));

    if (!employee || employee === owner) {
      throw new Error("No puedes contratarte a ti mismo.");
    }

    if (!Number.isFinite(salary) || salary < 0) {
      throw new Error("El salario no es válido.");
    }

    const transaction = database.transaction(() => {
      const company = database
        .prepare("SELECT * FROM companies WHERE owner = ?")
        .get(owner);

      if (!company) {
        throw new Error("No tienes ninguna empresa.");
      }

      accrueCompany(company.id);

      database
        .prepare(`
          INSERT INTO company_employees (
            company_id,
            jid,
            salary,
            hired_at
          )
          VALUES (?, ?, ?, ?)
        `)
        .run(
          company.id,
          employee,
          salary,
          Date.now()
        );

      database
        .prepare(`
          INSERT OR IGNORE INTO company_payroll (
            company_id,
            employee_jid,
            amount
          )
          VALUES (?, ?, 0)
        `)
        .run(company.id, employee);

      return true;
    });

    return transaction();
  },

  // ----------------------------------------------------
  // DESPEDIR EMPLEADO
  // ----------------------------------------------------

  fire(owner, employee) {
    owner = normalizeJid(owner);
    employee = normalizeJid(employee);

    const transaction = database.transaction(() => {
      const company = database
        .prepare("SELECT * FROM companies WHERE owner = ?")
        .get(owner);

      if (!company) {
        throw new Error("No tienes ninguna empresa.");
      }

      accrueCompany(company.id);

      const result = database
        .prepare(`
          DELETE FROM company_employees
          WHERE company_id = ?
            AND jid = ?
        `)
        .run(company.id, employee);

      if (!result.changes) {
        throw new Error("Ese usuario no trabaja en tu empresa.");
      }

      // Los salarios pendientes del empleado despedido
      // se conservan para que pueda cobrarlos.
      return true;
    });

    return transaction();
  },

  // ----------------------------------------------------
  // LISTA DE EMPLEADOS
  // ----------------------------------------------------

  getEmployees(owner) {
    owner = normalizeJid(owner);

    const company = database
      .prepare("SELECT * FROM companies WHERE owner = ?")
      .get(owner);

    if (!company) return [];

    accrueCompany(company.id);

    return database
      .prepare(`
        SELECT
          e.*,
          COALESCE(p.amount, 0) AS pending_salary
        FROM company_employees e
        LEFT JOIN company_payroll p
          ON p.company_id = e.company_id
          AND p.employee_jid = e.jid
        WHERE e.company_id = ?
        ORDER BY e.id ASC
      `)
      .all(company.id);
  },

  // ----------------------------------------------------
  // VENDER EMPRESA
  // ----------------------------------------------------

  sell(owner) {
    return this.sellAndDeposit(owner);
  },

  sellAndDeposit(owner) {
    owner = normalizeJid(owner);

    const transaction = database.transaction(() => {
      const company = database
        .prepare("SELECT * FROM companies WHERE owner = ?")
        .get(owner);

      if (!company) {
        throw new Error("No tienes ninguna empresa.");
      }

      accrueCompany(company.id);

      const current = database
        .prepare("SELECT * FROM companies WHERE id = ?")
        .get(company.id);

      const capital = Math.max(0, Number(current.capital) || 0);
      const balance = Math.max(0, Number(current.balance) || 0);

      const amount = capital + balance;

      database
        .prepare("DELETE FROM companies WHERE id = ?")
        .run(company.id);

      deposit(owner, amount);

      return amount;
    });

    return transaction();
  },

  // ----------------------------------------------------
  // CERRAR EMPRESA
  // ----------------------------------------------------

  close(owner) {
    owner = normalizeJid(owner);

    const transaction = database.transaction(() => {
      const company = database
        .prepare("SELECT * FROM companies WHERE owner = ?")
        .get(owner);

      if (!company) {
        throw new Error("No tienes ninguna empresa.");
      }

      accrueCompany(company.id);

      database
        .prepare("DELETE FROM companies WHERE id = ?")
        .run(company.id);

      return true;
    });

    return transaction();
  },

  // ----------------------------------------------------
  // NÓMINAS PENDIENTES
  // ----------------------------------------------------

  getPendingPayroll(owner) {
    owner = normalizeJid(owner);

    const company = database
      .prepare("SELECT * FROM companies WHERE owner = ?")
      .get(owner);

    if (!company) return [];

    accrueCompany(company.id);

    return database
      .prepare(`
        SELECT employee_jid, amount
        FROM company_payroll
        WHERE company_id = ?
          AND amount > 0
        ORDER BY id ASC
      `)
      .all(company.id);
  }
};

// ======================================================
// INICIALIZACIÓN
// ======================================================

// Al iniciar el módulo, se actualizan los ingresos
// y las nóminas pendientes de todas las empresas.
try {
  accrueAllCompanies();
} catch (error) {
  console.error("[COMPANIES] Error al actualizar empresas:", error);
}

export default companies;