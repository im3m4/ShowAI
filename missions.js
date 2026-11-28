import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const ticketPattern = /^[a-zA-Z0-9_-]{43}$/;
export const secret = () => randomBytes(32).toString('base64url');
export const digest = value => createHash('sha256').update(value).digest('hex');
const day = 24 * 60 * 60 * 1000;

export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function field(value, limit, label) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > limit) {
    throw new RequestError(400, `${label}: escribe entre 1 y ${limit} caracteres.`);
  }
  return text;
}

export function validateMission(input) {
  if (!Array.isArray(input?.steps) || input.steps.length < 1 || input.steps.length > 8) {
    throw new RequestError(400, 'Define entre 1 y 8 turnos.');
  }
  return {
    title: field(input.title, 120, 'Nombre'),
    goal: field(input.goal, 8000, 'Objetivo'),
    steps: input.steps.map(step => ({
      role: field(step?.role, 80, 'Rol'),
      assistant: field(step?.assistant, 50, 'Asistente'),
      task: field(step?.task, 2500, 'Instrucciones'),
      output: null,
    })),
  };
}

export function openMissions(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS missions (
      id TEXT PRIMARY KEY, workspace TEXT NOT NULL REFERENCES workspaces(id),
      created INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS missions_workspace ON missions(workspace, created DESC);
    CREATE TABLE IF NOT EXISTS tickets (
      hash TEXT PRIMARY KEY, workspace TEXT NOT NULL REFERENCES workspaces(id),
      mission TEXT REFERENCES missions(id), step INTEGER, expires INTEGER NOT NULL,
      created_mission TEXT REFERENCES missions(id)
    );
    CREATE INDEX IF NOT EXISTS tickets_expiry ON tickets(expires);
    CREATE INDEX IF NOT EXISTS tickets_scope ON tickets(workspace, mission, step);
  `);
  const one = (sql, ...params) => db.prepare(sql).get(...params);
  const write = (sql, ...params) => db.prepare(sql).run(...params);
  const decode = row => ({ id: row.id, created: row.created, ...JSON.parse(row.data) });
  const active = mission => mission.steps.findIndex(step => step.output === null);

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function get(workspace, id) {
    const row = one('SELECT * FROM missions WHERE workspace = ? AND id = ?', workspace, id);
    if (!row) throw new RequestError(404, 'No se encontró la misión.');
    return decode(row);
  }

  function create(workspace, mission) {
    const { count } = one('SELECT count(*) AS count FROM missions WHERE workspace = ?', workspace);
    if (count >= 100) throw new RequestError(409, 'Este espacio llegó al límite de 100 misiones.');
    const id = randomUUID();
    const created = Date.now();
    write('INSERT INTO missions VALUES (?, ?, ?, ?)', id, workspace, created, JSON.stringify(mission));
    return { id, created, ...mission };
  }

  function ticketFor(code) {
    const ticket = ticketPattern.test(code) && one(
      'SELECT * FROM tickets WHERE hash = ? AND expires > ?', digest(code), Date.now(),
    );
    if (!ticket) throw new RequestError(404, 'Código inválido, revocado o vencido.');
    return ticket;
  }

  function stepFor(code) {
    const ticket = ticketFor(code);
    if (ticket.step === null) throw new RequestError(400, 'Este código es para crear una misión.');
    return { ticket, mission: get(ticket.workspace, ticket.mission) };
  }

  return {
    close: () => db.close(),
    enroll() {
      const key = secret();
      write('INSERT INTO workspaces VALUES (?)', digest(key));
      return key;
    },
    workspace(key) {
      const id = key && ticketPattern.test(key) && digest(key);
      if (!id || !one('SELECT id FROM workspaces WHERE id = ?', id)) {
        throw new RequestError(401, 'Abre un espacio para acceder a tus misiones.');
      }
      return id;
    },
    list(workspace) {
      return db.prepare('SELECT * FROM missions WHERE workspace = ? ORDER BY created DESC, rowid DESC')
        .all(workspace).map(decode);
    },
    create: (workspace, input) => transaction(() => create(workspace, validateMission(input))),
    issue(workspace, id = null, expectedStep) {
      return transaction(() => {
        let step = null;
        if (id) {
          step = active(get(workspace, id));
          if (step < 0) throw new RequestError(409, 'La misión ya está completa.');
          if (expectedStep !== step) throw new RequestError(409, 'El turno cambió. Vuelve a seleccionar el turno activo.');
        }
        const code = secret();
        const expires = Date.now() + day;
        write('DELETE FROM tickets WHERE expires <= ?', Date.now());
        write('DELETE FROM tickets WHERE workspace = ? AND mission IS ? AND step IS ?', workspace, id, step);
        write('INSERT INTO tickets (hash, workspace, mission, step, expires) VALUES (?, ?, ?, ?, ?)',
          digest(code), workspace, id, step, expires);
        return { code, expires };
      });
    },
    createFromTicket(code, input) {
      return transaction(() => {
        const ticket = ticketFor(code);
        if (ticket.step !== null) throw new RequestError(400, 'Este código es para ejecutar un turno.');
        if (ticket.created_mission) {
          return { id: ticket.created_mission, saved: true };
        }
        const mission = create(ticket.workspace, validateMission(input));
        write('UPDATE tickets SET created_mission = ? WHERE hash = ?', mission.id, ticket.hash);
        return { id: mission.id, saved: true };
      });
    },
    readStep(code) {
      const { ticket, mission } = stepFor(code);
      const { role, assistant, task, output } = mission.steps[ticket.step];
      if (output !== null) return { completed: true };
      return {
        title: mission.title, goal: mission.goal, role, assistant, task,
        previousResults: mission.steps.slice(0, ticket.step).map(({ role, output }) => ({ role, output })),
      };
    },
    submit(code, value) {
      const output = field(value, 16000, 'Resultado');
      return transaction(() => {
        const { ticket, mission } = stepFor(code);
        const step = mission.steps[ticket.step];
        if (step.output !== output) {
          if (active(mission) !== ticket.step) {
            throw new RequestError(409, 'Ya se guardó otro resultado para este turno.');
          }
          step.output = output;
          step.completedAt = Date.now();
          const { title, goal, steps } = mission;
          write('UPDATE missions SET data = ? WHERE id = ?', JSON.stringify({ title, goal, steps }), mission.id);
        }
        return { saved: true, missionCompleted: active(mission) === -1 };
      });
    },
  };
}
