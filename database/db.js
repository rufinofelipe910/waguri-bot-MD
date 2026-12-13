import Database from "better-sqlite3";
import { mkdirSync } from "fs";
import { fileURLToPath } from "url";
import path from "path";
import config from "../config.js";

/* =================================
   REY RUFINO DATABASE 👑
   SQLite Persistent Database
   ================================= */

// RUTA ABSOLUTA DE LA BASE DE DATOS
const __dirname = path.dirname(fileURLToPath(import.meta.url));

mkdirSync(__dirname, { recursive: true });

const DB_PATH = path.join(__dirname, "yuta.sqlite");

// CONEXIÓN SQLITE
const db_instance = new Database(DB_PATH);

// CONFIGURACIÓN DE DURABILIDAD
db_instance.pragma("journal_mode = WAL");
db_instance.pragma("synchronous = FULL");
db_instance.pragma("wal_autocheckpoint = 1000");
db_instance.pragma("busy_timeout = 10000");
db_instance.pragma("foreign_keys = ON");

// TABLAS
db_instance.exec(`
  CREATE TABLE IF NOT EXISTS users (
    jid TEXT PRIMARY KEY,
    data TEXT DEFAULT '{}'
  );

  CREATE TABLE IF NOT EXISTS groups (
    jid TEXT PRIMARY KEY,
    data TEXT DEFAULT '{}'
  );

  CREATE TABLE IF NOT EXISTS bots (
    jid TEXT PRIMARY KEY,
    data TEXT DEFAULT '{}'
  );

  CREATE TABLE IF NOT EXISTS user_waifus (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    jid TEXT,
    name TEXT,
    image TEXT,
    rarity TEXT,
    FOREIGN KEY (jid) REFERENCES users(jid)
  );
`);

// JERARQUÍA
const hierarchy = [
  "user",
  "premium",
  "mod",
  "coowner",
  "owner"
];

// NORMALIZACIÓN DE JID
function normalizeJid(jid = "") {
  return String(jid)
    .split("@")[0]
    .split(":")[0];
}

// CONSULTAS PREPARADAS
const stmts = {

  getUser: db_instance.prepare(
    "SELECT data FROM users WHERE jid = ?"
  ),

  insertUser: db_instance.prepare(
    "INSERT INTO users (jid, data) VALUES (?, ?)"
  ),

  updateUser: db_instance.prepare(
    "UPDATE users SET data = ? WHERE jid = ?"
  ),

  deleteUser: db_instance.prepare(
    "DELETE FROM users WHERE jid = ?"
  ),

  getAllUsers: db_instance.prepare(
    "SELECT jid, data FROM users"
  ),

  getGroup: db_instance.prepare(
    "SELECT data FROM groups WHERE jid = ?"
  ),

  insertGroup: db_instance.prepare(
    "INSERT INTO groups (jid, data) VALUES (?, ?)"
  ),

  updateGroup: db_instance.prepare(
    "UPDATE groups SET data = ? WHERE jid = ?"
  ),

  getBot: db_instance.prepare(
    "SELECT data FROM bots WHERE jid = ?"
  ),

  insertBot: db_instance.prepare(
    "INSERT INTO bots (jid, data) VALUES (?, ?)"
  ),

  updateBot: db_instance.prepare(
    "UPDATE bots SET data = ? WHERE jid = ?"
  ),

  deleteBot: db_instance.prepare(
    "DELETE FROM bots WHERE jid = ?"
  ),

  getAllBots: db_instance.prepare(
    "SELECT jid, data FROM bots"
  ),

  moveWaifus: db_instance.prepare(
    "UPDATE user_waifus SET jid = ? WHERE jid = ?"
  )
};

/* =================================
   MIGRACIÓN DE USUARIOS
   ================================= */

function migrateUserKeys() {

  const rows = db_instance
    .prepare(
      "SELECT jid, data FROM users WHERE jid LIKE '%@%' OR jid LIKE '%:%'"
    )
    .all();

  if (!rows.length) return;

  const total = (user) =>
    (Number(user.bolsillo) || 0) +
    (Number(user.banco) || 0);

  const run = db_instance.transaction(() => {

    const groups = new Map();

    for (const row of rows) {

      const key = normalizeJid(row.jid);

      if (!groups.has(key)) {
        groups.set(key, []);
      }

      let data = {};

      try {
        data = JSON.parse(row.data || "{}");
      } catch {
        data = {};
      }

      groups.get(key).push({
        jid: row.jid,
        data
      });
    }

    for (const [key, olds] of groups) {

      const existing = stmts.getUser.get(key);

      const all = [
        ...olds.map(old => old.data)
      ];

      if (existing) {
        try {
          all.push(JSON.parse(existing.data || "{}"));
        } catch {}
      }

      const sorted = [...all].sort(
        (a, b) => total(b) - total(a)
      );

      const merged = Object.assign(
        {},
        ...[...sorted].reverse()
      );

      Object.assign(merged, sorted[0]);

      merged.role =
        all
          .map(user => user.role)
          .filter(role => role && role !== "user")[0] || "user";

      merged.banned = all.some(
        user => user.banned === true
      );

      merged.registeredAt =
        all
          .map(user => user.registeredAt)
          .filter(Boolean)
          .sort()[0] || new Date().toISOString();

      if (existing) {

        stmts.updateUser.run(
          JSON.stringify(merged),
          key
        );

      } else {

        stmts.insertUser.run(
          key,
          JSON.stringify(merged)
        );

      }

      // MOVER WAIFUS ANTES DE ELIMINAR FILAS ANTIGUAS
      for (const old of olds) {

        stmts.moveWaifus.run(
          key,
          old.jid
        );

        stmts.deleteUser.run(old.jid);

      }
    }

  });

  run();
}

migrateUserKeys();

/* =================================
   USUARIOS
   ================================= */

function getUser(jid) {

  const key = normalizeJid(jid);

  const row = stmts.getUser.get(key);

  if (!row) {

    const defaultUser = {

      role: "user",

      banned: false,

      bolsillo: 0,

      banco: 0,

      inventario: [],

      lastWork: 0,

      lastCrime: 0,

      lastRobBank: 0,

      lastDaily: 0,

      lastWeekly: 0,

      lastMonthly: 0,

      job: null,

      registeredAt: new Date().toISOString()

    };

    stmts.insertUser.run(
      key,
      JSON.stringify(defaultUser)
    );

    return defaultUser;
  }

  return JSON.parse(row.data);
}

/* =================================
   GRUPOS
   ================================= */

function getGroup(jid) {

  const row = stmts.getGroup.get(jid);

  if (!row) {

    const defaultGroup = {

      welcome: true,

      welcomeText: null,

      antilink: false,

      primaryBot: null,

      adminMode: false

    };

    stmts.insertGroup.run(
      jid,
      JSON.stringify(defaultGroup)
    );

    return defaultGroup;
  }

  const data = JSON.parse(row.data);

  if (data.welcome === undefined) {
    data.welcome = true;
  }

  return data;
}

/* =================================
   BOTS
   ================================= */

function getBot(jid) {

  const row = stmts.getBot.get(jid);

  if (!row) {

    const defaultBot = {

      label: "Subbot",

      isMain: false,

      status: "offline"

    };

    stmts.insertBot.run(
      jid,
      JSON.stringify(defaultBot)
    );

    return defaultBot;
  }

  return JSON.parse(row.data);
}

/* =================================
   BASE DE DATOS PRINCIPAL
   ================================= */

export const db = {

  /* USUARIOS */

  getUser,

  setUser(jid, dataObject) {

    const currentData = getUser(jid);

    const updatedData = {
      ...currentData,
      ...dataObject
    };

    stmts.updateUser.run(
      JSON.stringify(updatedData),
      normalizeJid(jid)
    );

    return updatedData;
  },

  deleteUser(jid) {

    if (!jid) return;

    const key = normalizeJid(jid);

    stmts.deleteUser.run(key);

  },

  /* GRUPOS */

  getGroup,

  setGroup(jid, dataObject) {

    const currentData = getGroup(jid);

    const updatedData = {
      ...currentData,
      ...dataObject
    };

    stmts.updateGroup.run(
      JSON.stringify(updatedData),
      jid
    );

    return updatedData;
  },

  /* BOTS */

  getBot,

  setBot(jid, dataObject, force = false) {

    const currentData = getBot(jid);

    if (
      currentData.isMain === true &&
      dataObject.isMain === false &&
      !force
    ) {
      return;
    }

    const updatedData = force
      ? { ...dataObject }
      : { ...currentData, ...dataObject };

    stmts.updateBot.run(
      JSON.stringify(updatedData),
      jid
    );

    return updatedData;
  },

  deleteBot(jid) {

    if (!jid) return;

    stmts.deleteBot.run(jid);

  },

  getAllBots() {

    const rows = stmts.getAllBots.all();

    return rows.map(row => ({
      id: row.jid,
      jid: row.jid,
      ...JSON.parse(row.data)
    }));

  },

  getOnlineBots() {

    return this.getAllBots().filter(
      bot => bot.status === "online"
    );

  },

  /* TODOS LOS USUARIOS */

  getAllUsers() {

    const rows = stmts.getAllUsers.all();

    return rows.map(row => ({
      id: row.jid,
      jid: row.jid,
      ...JSON.parse(row.data)
    }));

  },

  /* ROLES */

  hasRole(jid, role) {

    const numeroLimpio = normalizeJid(jid);

    const esOwnerGlobal =
      config.ownerNumber?.includes(numeroLimpio);

    const esCoOwnerGlobal =
      config.coOwners?.includes(numeroLimpio);

    if (esOwnerGlobal) return true;

    if (
      esCoOwnerGlobal &&
      hierarchy.indexOf("coowner") >= hierarchy.indexOf(role)
    ) {
      return true;
    }

    const user = getUser(jid);

    return (
      hierarchy.indexOf(user.role) >=
      hierarchy.indexOf(role)
    );

  },

  setRole(jid, role) {

    this.setUser(jid, { role });

  },

  isBanned(jid) {

    return getUser(jid).banned === true;

  },

  ban(jid) {

    this.setUser(jid, { banned: true });

  },

  unban(jid) {

    this.setUser(jid, { banned: false });

  },

  /* GRUPOS PRINCIPALES */

  setPrimary(groupJid, botId) {

    this.setGroup(groupJid, {
      primaryBot: botId
    });

  },

  getPrimary(groupJid) {

    return getGroup(groupJid).primaryBot || null;

  },

  delPrimary(groupJid) {

    const group = getGroup(groupJid);

    delete group.primaryBot;

    stmts.updateGroup.run(
      JSON.stringify(group),
      groupJid
    );

  },

  /* =================================
     ECONOMÍA 💰
     ================================= */

  getEco(jid) {

    const user = getUser(jid);

    return {

      // CONSERVAR TODOS LOS DATOS DEL USUARIO
      ...user,

      bolsillo: user.bolsillo ?? 0,

      banco: user.banco ?? 0,

      inventario: user.inventario ?? [],

      lastWork: user.lastWork ?? 0,

      lastCrime: user.lastCrime ?? 0,

      lastRobBank: user.lastRobBank ?? 0,

      lastDaily: user.lastDaily ?? 0,

      lastWeekly: user.lastWeekly ?? 0,

      lastMonthly: user.lastMonthly ?? 0,

      job: user.job ?? null

    };

  },

  setEco(jid, dataObject) {

    return this.setUser(jid, dataObject);

  },

  updateBalance(jid, amount) {

    const user = getUser(jid);

    const nuevoBolsillo =
      (user.bolsillo ?? 0) + amount;

    return this.setUser(jid, {
      bolsillo: nuevoBolsillo
    });

  },

  /* =================================
     WAIFUS 💕
     ================================= */

  addWaifu(jid, waifu) {

    const key = normalizeJid(jid);

    getUser(key);

    db_instance.prepare(`
      INSERT INTO user_waifus
      (jid, name, image, rarity)
      VALUES (?, ?, ?, ?)
    `).run(
      key,
      waifu.name,
      waifu.image || "",
      waifu.rarity || "Común"
    );

  },

  getWaifus(jid) {

    return db_instance.prepare(`
      SELECT *
      FROM user_waifus
      WHERE jid = ?
    `).all(normalizeJid(jid));

  },

  /* =================================
     MANTENIMIENTO SQLITE
     ================================= */

  getDatabasePath() {

    return DB_PATH;

  },

  checkpoint() {

    return db_instance.pragma("wal_checkpoint(TRUNCATE)");

  },

  close() {

    if (db_instance.open) {

      db_instance.pragma("wal_checkpoint(TRUNCATE)");

      db_instance.close();

      console.log("💾 Base de datos cerrada correctamente.");

    }

  }

};

// INFORMACIÓN DE INICIO
console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━");
console.log("👑 REY RUFINO DATABASE");
console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━");
console.log("📦 Archivo:", DB_PATH);
console.log("💾 SQLite:", db_instance.open ? "CONECTADA" : "DESCONECTADA");
console.log("🔒 Modo:", "WAL + FULL SYNCHRONOUS");
console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━");