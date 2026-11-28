const $ = id => document.getElementById(id);
const providers = {
  ChatGPT: 'https://chatgpt.com/',
  Claude: 'https://claude.ai/new',
  Gemini: 'https://gemini.google.com/app',
  Grok: 'https://grok.com/',
  Perplexity: 'https://www.perplexity.ai/',
};
const connections = [
  {
    name: 'ChatGPT', mark: 'C', href: 'https://chatgpt.com/#settings/Plugins',
    status: 'Según tu plan',
    note: 'Abre Plugins y agrega un servidor MCP personalizado. Las acciones de escritura requieren un plan compatible.',
  },
  {
    name: 'Claude', mark: 'A', href: 'https://claude.ai/customize/connectors',
    status: 'MCP remoto',
    note: 'Añade ShowAI como conector personalizado y elige “No sign in”.',
  },
  {
    name: 'Gemini', mark: 'G', href: 'https://gemini.google.com/devmode',
    status: 'Acceso limitado',
    note: 'Abre Developer Mode y agrega la URL HTTPS. Actualmente exige 18+, cuenta personal y disponibilidad regional.',
  },
  {
    name: 'Grok', mark: 'X', href: 'https://grok.com/connectors',
    status: 'MCP remoto',
    note: 'Crea un conector Custom, pega la URL y selecciona acceso sin autenticación.',
  },
  {
    name: 'Perplexity', mark: 'P', href: 'https://www.perplexity.ai/computer/plugins',
    status: 'Pro / Max / Enterprise',
    note: 'Añade un MCP remoto desde Plugins y usa Streamable HTTP con autenticación None.',
  },
];
const defaults = [
  ['Investigación', 'Claude', 'Reúne evidencia y plantea opciones con sus fuentes.'],
  ['Revisión', 'Claude', 'Revisa la evidencia, identifica vacíos y contrasta las opciones.'],
  ['Síntesis', 'Claude', 'Integra los hallazgos y entrega una conclusión accionable.'],
];
let key = localStorage.getItem('showai-workspace');
let missions = [];
let selected;
let lastSnapshot;
let refreshInProgress = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function renderConnections() {
  const cards = connections.map(connection => {
    const card = element('article', '', 'provider-card');
    const identity = element('div', '', 'provider-identity');
    identity.append(element('span', connection.mark, 'provider-mark'));
    const copy = element('div');
    copy.append(element('h3', connection.name), element('p', connection.note));
    identity.append(copy);
    const action = element('div', '', 'provider-action');
    action.append(element('span', connection.status, 'provider-status'));
    const link = element('a', 'Abrir configuración ↗');
    link.href = connection.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    action.append(link);
    card.append(identity, action);
    return card;
  });
  $('provider-list').replaceChildren(...cards);
}

async function api(path, { body, method = 'GET', token = key } = {}) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function report(dialog, message = '') {
  const container = dialog ? dialog.querySelector('.dialog-status') : $('status');
  container.textContent = message;
}

function open(dialog) {
  report(dialog);
  dialog.showModal();
}

async function act(button, dialog, work) {
  button.disabled = true;
  try {
    report(dialog);
    await work();
  } catch (error) {
    report(dialog, error.message);
  } finally {
    button.disabled = false;
  }
}

function action(button, dialog, handler) {
  button.addEventListener('click', () => act(button, dialog, handler));
}

function form(formNode, dialog, handler) {
  formNode.addEventListener('submit', event => {
    event.preventDefault();
    act(event.submitter, dialog, () => handler(new FormData(formNode)));
  });
}

function setWorkspace(token, list) {
  localStorage.setItem('showai-workspace', token);
  key = token;
  missions = list;
  selected = list[0]?.id;
  lastSnapshot = undefined;
  render();
}

function render() {
  const mission = missions.find(item => item.id === selected);
  $('welcome').hidden = !!key;
  $('empty').hidden = !key || !!mission;
  $('detail').hidden = !mission;
  $('new').disabled = !key;
  $('create-in-chat').disabled = !key;
  $('missions').replaceChildren(...missions.map(item => {
    const button = element('button', item.title);
    button.setAttribute('aria-current', item.id === selected ? 'true' : 'false');
    button.addEventListener('click', () => {
      selected = item.id;
      render();
      window.scrollTo(0, 0);
    });
    return button;
  }));
  if (mission) renderMission(mission);
}

function renderMission(mission) {
  const completed = mission.steps.filter(step => step.output !== null).length;
  const detail = $('detail');
  const openResults = [...detail.querySelectorAll('details[open]')].map(node => node.dataset.result);
  const progress = element('progress');
  progress.max = mission.steps.length;
  progress.value = completed;
  progress.setAttribute('aria-label', 'Progreso de la misión');
  detail.replaceChildren(
    element('p', completed === mission.steps.length ? 'Misión completa' : 'Misión en curso', 'eyebrow'),
    element('h1', mission.title),
    element('p', mission.goal, 'goal'),
    progress,
    element('p', completed + ' de ' + mission.steps.length + ' turnos completados'),
  );
  mission.steps.forEach((step, index) => {
    const current = completed === index;
    const article = element('article', '', current ? 'turn current' : 'turn');
    const heading = element('div', '', 'turn-head');
    const labels = element('div');
    labels.append(element('h3', step.role), element('small', step.assistant));
    const state = step.output !== null ? 'Entregado' : current ? 'En turno' : 'En espera';
    heading.append(labels, element('span', state, 'state'));
    article.append(heading, element('p', step.task, 'goal'));
    if (step.output !== null) {
      const result = element('details');
      result.dataset.result = mission.id + ':' + index;
      result.open = openResults.includes(result.dataset.result) || completed === index + 1;
      result.append(element('summary', 'Ver entrega'), element('p', step.output, 'result'));
      article.append(result);
    }
    if (current) {
      const button = element('button', 'Preparar turno ↗', 'primary');
      action(button, null, () => prepare(mission.id, step.assistant, index));
      article.append(button);
    }
    detail.append(article);
  });
}

async function refresh(force = false) {
  if (!key || refreshInProgress) return;
  refreshInProgress = true;
  const token = key;
  try {
    const list = await api('/api/missions', { token });
    if (key !== token) return;
    const snapshot = JSON.stringify(list);
    if (force || snapshot !== lastSnapshot) {
      lastSnapshot = snapshot;
      missions = list;
      if (!list.some(item => item.id === selected)) selected = list[0]?.id;
      render();
    }
    report(null);
  } catch (error) {
    report(null, error.message);
  } finally {
    refreshInProgress = false;
  }
}

async function prepare(missionId, assistant, step) {
  const path = missionId ? '/api/missions/' + missionId + '/tickets' : '/api/tickets';
  const ticket = await api(path, { method: 'POST', body: missionId ? { step } : undefined });
  const code = ticket.code;
  $('handoff-title').textContent = missionId ? 'Ejecutar turno en ' + assistant : 'Crear misión desde tu IA';
  $('prompt').value = missionId
    ? 'Usa el conector ShowAI. Llama a showai_read_step con code ' + code +
      '. Haz solo el trabajo del turno asignado y usa los resultados previos como contexto. ' +
      'Guarda tu entrega completa con showai_submit_step, usando el mismo code y el texto en output. ' +
      'Confirma la entrega solamente cuando ShowAI indique que la guardó.'
    : 'Usa el conector ShowAI y ayúdame a definir una misión. Pregúntame por el objetivo y los turnos; ' +
      'cada turno lleva role, assistant y task. Cuando te confirme el contenido, ' +
      'llama a showai_create_mission con title, goal, steps y code ' + code + '.';
  const link = $('assistant-link');
  link.hidden = !Object.hasOwn(providers, assistant);
  if (!link.hidden) link.href = providers[assistant];
  if ($('setup').open) $('setup').close();
  open($('handoff'));
}

function addStep([role = '', assistant = 'Claude', task = ''] = []) {
  const panel = element('fieldset');
  panel.append(element('legend'));
  const row = element('div', '', 'fields');
  function input(label, name, value, maxLength, multiline = false) {
    const wrapper = element('label', label);
    const control = element(multiline ? 'textarea' : 'input');
    control.name = name;
    control.required = true;
    control.maxLength = maxLength;
    control.value = value;
    if (multiline) control.rows = 2;
    wrapper.append(control);
    return wrapper;
  }
  const assistantLabel = element('label', 'Asistente');
  const assistantSelect = element('select');
  assistantSelect.name = 'assistant';
  assistantSelect.required = true;
  connections.forEach(connection => {
    const option = element('option', connection.name);
    option.value = connection.name;
    option.selected = connection.name === assistant;
    assistantSelect.append(option);
  });
  assistantLabel.append(assistantSelect);
  row.append(input('Rol', 'role', role, 80), assistantLabel);
  panel.append(row, input('Instrucciones', 'task', task, 2500, true));
  const remove = element('button', 'Quitar turno', 'quiet');
  remove.type = 'button';
  remove.addEventListener('click', () => {
    panel.remove();
    labelSteps();
  });
  panel.append(remove);
  $('steps').append(panel);
  labelSteps();
}

function labelSteps() {
  const steps = [...$('steps').children];
  steps.forEach((step, index) => {
    step.querySelector('legend').textContent = 'Turno ' + (index + 1);
    step.querySelector('button').disabled = steps.length === 1;
  });
  $('add-step').disabled = steps.length >= 8;
}

function openComposer() {
  $('create').reset();
  $('steps').replaceChildren();
  defaults.forEach(addStep);
  open($('composer'));
}

function workspaceView(showActions) {
  $('enroll').hidden = showActions;
  $('restore').hidden = showActions;
  $('workspace-actions').hidden = !showActions;
}

function openWorkspace() {
  workspaceView(!!key);
  open($('workspace'));
}

async function copy(value, dialog, fallback) {
  try {
    await navigator.clipboard.writeText(value);
    report(dialog, 'Copiado.');
  } catch {
    fallback?.select();
    report(dialog, 'El navegador bloqueó la copia automática. ' +
      (fallback ? 'Copia el texto seleccionado.' : 'Abre ShowAI por HTTPS para copiar la clave.'));
  }
}

$('new').addEventListener('click', openComposer);
$('first').addEventListener('click', openComposer);
$('start').addEventListener('click', openWorkspace);
$('space').addEventListener('click', openWorkspace);
$('add-step').addEventListener('click', () => addStep());
$('connections').addEventListener('click', () => {
  $('endpoint').value = location.origin + '/mcp';
  open($('setup'));
});
document.querySelectorAll('.close').forEach(button => {
  button.addEventListener('click', () => button.closest('dialog').close());
});
action($('copy-prompt'), $('handoff'), () => copy($('prompt').value, $('handoff'), $('prompt')));
action($('copy-endpoint'), $('setup'), () => copy($('endpoint').value, $('setup'), $('endpoint')));
action($('copy-key'), $('workspace'), () => copy(key, $('workspace')));
$('switch-space').addEventListener('click', () => workspaceView(false));
$('handoff').addEventListener('close', () => { $('prompt').value = ''; });
action($('create-in-chat'), $('setup'), () => prepare());
form($('enroll'), $('workspace'), async values => {
  const { key: token } = await api('/api/workspaces', {
    method: 'POST', body: { accessKey: values.get('accessKey') },
  });
  setWorkspace(token, []);
  $('enroll').reset();
  $('workspace').close();
});
form($('restore'), $('workspace'), async values => {
  const token = values.get('key').trim();
  setWorkspace(token, await api('/api/missions', { token }));
  $('restore').reset();
  $('workspace').close();
});
form($('create'), $('composer'), async values => {
  const steps = [...$('steps').children].map(panel => ({
    role: panel.querySelector('[name="role"]').value,
    assistant: panel.querySelector('[name="assistant"]').value,
    task: panel.querySelector('[name="task"]').value,
  }));
  const mission = await api('/api/missions', {
    method: 'POST', body: { title: values.get('title'), goal: values.get('goal'), steps },
  });
  missions.unshift(mission);
  selected = mission.id;
  lastSnapshot = undefined;
  render();
  $('composer').close();
});
render();
renderConnections();
refresh();
setInterval(() => {
  if (!document.hidden) refresh();
}, 4000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
