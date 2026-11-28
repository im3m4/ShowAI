import { randomUUID } from 'node:crypto';
import { digest, RequestError, secret, ticketPattern, validateMission } from './missions.js';

const day = 24 * 60 * 60 * 1000;
const path = {
  workspace: id => `workspaces/${id}/workspace.json`,
  missions: id => `workspaces/${id}/missions/`,
  mission: (workspace, id) => `workspaces/${workspace}/missions/${id}.json`,
  ticket: hash => `tickets/${hash}.json`,
  result: hash => `results/${hash}.json`,
};

async function sdk() {
  return import('@vercel/blob');
}

async function read(pathname) {
  const { get } = await sdk();
  const result = await get(pathname, { access: 'private', useCache: false });
  if (result?.statusCode !== 200) return null;
  return new Response(result.stream).json();
}

async function write(pathname, value, overwrite = true) {
  const { put } = await sdk();
  return put(pathname, JSON.stringify(value), {
    access: 'private',
    addRandomSuffix: false,
    allowOverwrite: overwrite,
    contentType: 'application/json',
  });
}

function active(mission) {
  return mission.steps.findIndex(step => step.output === null);
}

export function openBlobMissions() {
  async function workspace(key) {
    const id = key && ticketPattern.test(key) && digest(key);
    if (!id || !await read(path.workspace(id))) {
      throw new RequestError(401, 'Abre un espacio para acceder a tus misiones.');
    }
    return id;
  }

  async function get(workspaceId, id) {
    const mission = await read(path.mission(workspaceId, id));
    if (!mission) throw new RequestError(404, 'No se encontró la misión.');
    return mission;
  }

  async function list(workspaceId) {
    const { list: listBlobs } = await sdk();
    const { blobs, hasMore } = await listBlobs({
      prefix: path.missions(workspaceId),
      limit: 100,
    });
    if (hasMore) throw new RequestError(409, 'Este espacio llegó al límite de 100 misiones.');
    const missions = await Promise.all(blobs.map(blob => read(blob.pathname)));
    return missions.filter(Boolean).sort((a, b) => b.created - a.created);
  }

  async function create(workspaceId, input, fixedId) {
    const missions = await list(workspaceId);
    if (missions.length >= 100) throw new RequestError(409, 'Este espacio llegó al límite de 100 misiones.');
    const mission = { id: fixedId || randomUUID(), created: Date.now(), ...validateMission(input) };
    const existing = await read(path.mission(workspaceId, mission.id));
    if (existing) return existing;
    try {
      await write(path.mission(workspaceId, mission.id), mission, false);
    } catch (error) {
      const winner = fixedId && await read(path.mission(workspaceId, mission.id));
      if (winner) return winner;
      throw error;
    }
    return mission;
  }

  async function ticketFor(code) {
    const hash = ticketPattern.test(code) && digest(code);
    const ticket = hash && await read(path.ticket(hash));
    if (!ticket || ticket.expires <= Date.now()) {
      throw new RequestError(404, 'Código inválido, revocado o vencido.');
    }
    return { ...ticket, hash };
  }

  async function stepFor(code) {
    const ticket = await ticketFor(code);
    if (ticket.step === null) throw new RequestError(400, 'Este código es para crear una misión.');
    const mission = await get(ticket.workspace, ticket.mission);
    if (mission.steps[ticket.step]?.ticketHash !== ticket.hash) {
      throw new RequestError(404, 'Código inválido, revocado o vencido.');
    }
    return { ticket, mission };
  }

  return {
    close() {},
    async enroll() {
      const key = secret();
      const id = digest(key);
      await write(path.workspace(id), { created: Date.now() }, false);
      return key;
    },
    workspace,
    list,
    create,
    async issue(workspaceId, id = null, expectedStep) {
      const code = secret();
      const hash = digest(code);
      const ticket = {
        workspace: workspaceId,
        mission: id,
        step: null,
        expires: Date.now() + day,
        missionId: randomUUID(),
      };
      let mission;
      if (id) {
        mission = await get(workspaceId, id);
        ticket.step = active(mission);
        if (ticket.step < 0) throw new RequestError(409, 'La misión ya está completa.');
        if (expectedStep !== ticket.step) {
          throw new RequestError(409, 'El turno cambió. Vuelve a seleccionar el turno activo.');
        }
        mission.steps[ticket.step].ticketHash = hash;
      }
      await write(path.ticket(hash), ticket, false);
      if (id) await write(path.mission(workspaceId, id), mission);
      return { code, expires: ticket.expires };
    },
    async createFromTicket(code, input) {
      const ticket = await ticketFor(code);
      if (ticket.step !== null) throw new RequestError(400, 'Este código es para ejecutar un turno.');
      const existing = await read(path.mission(ticket.workspace, ticket.missionId));
      if (existing) return { id: existing.id, saved: true };
      const mission = await create(ticket.workspace, input, ticket.missionId);
      return { id: mission.id, saved: true };
    },
    async readStep(code) {
      const { ticket, mission } = await stepFor(code);
      const { role, assistant, task, output } = mission.steps[ticket.step];
      if (output !== null) return { completed: true };
      return {
        title: mission.title,
        goal: mission.goal,
        role,
        assistant,
        task,
        previousResults: mission.steps.slice(0, ticket.step).map(({ role, output }) => ({ role, output })),
      };
    },
    async submit(code, value) {
      const output = typeof value === 'string' ? value.trim() : '';
      if (!output || output.length > 16000) {
        throw new RequestError(400, 'Resultado: escribe entre 1 y 16000 caracteres.');
      }
      const { ticket, mission } = await stepFor(code);
      const resultPath = path.result(ticket.hash);
      const prior = await read(resultPath);
      if (prior && prior.output !== output) {
        throw new RequestError(409, 'Ya se guardó otro resultado para este turno.');
      }
      if (!prior) {
        try {
          await write(resultPath, { output, completedAt: Date.now() }, false);
        } catch {
          const winner = await read(resultPath);
          if (winner?.output !== output) {
            throw new RequestError(409, 'Ya se guardó otro resultado para este turno.');
          }
        }
      }
      const current = await get(ticket.workspace, ticket.mission);
      if (current.steps[ticket.step].output === null) {
        current.steps[ticket.step].output = output;
        current.steps[ticket.step].completedAt = Date.now();
        await write(path.mission(ticket.workspace, ticket.mission), current);
      }
      return { saved: true, missionCompleted: active(current) === -1 };
    },
  };
}

