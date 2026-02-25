require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3005;
const HISTORY_DIR = path.join(__dirname, 'history');
const APPS_DIR = path.join(__dirname, 'Apps');
const SETTINGS_FILE = path.join(__dirname, 'settings.json');

// simple in-memory activity log for display in settings UI
const ACTIVITY_LOG = [];
function addActivity(msg) {
  const entry = { ts: new Date().toISOString(), msg };
  ACTIVITY_LOG.push(entry);
  if (ACTIVITY_LOG.length > 500) ACTIVITY_LOG.shift();
}

// expose log to frontend
app.get('/api/activity', (req, res) => {
  res.json(ACTIVITY_LOG);
});
const TELEGRAM_STATE_FILE = path.join(HISTORY_DIR, 'telegram-state.json');
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || 'http://localhost:3005').replace(/\/$/, '');

if (!fs.existsSync(HISTORY_DIR)) { fs.mkdirSync(HISTORY_DIR); }
if (!fs.existsSync(APPS_DIR)) { fs.mkdirSync(APPS_DIR); }

const DEFAULT_TEAM_AGENTS = [
  {
    id: 'coordinator',
    name: 'Coordinator',
    cliAgent: '',
    model: 'gpt-5-mini',
    role: 'Orchestrate agents, review progress, and manage communication between roles. Ensure the solution is complete and consistent.',
    skills: ['orchestration', 'communication management', 'quality oversight']
  },
  {
    id: 'planner',
    name: 'Planner Agent',
    cliAgent: '',
    model: 'gpt-5-mini',
    role: 'Decompose the user task into technical segments, considering the previous agent outputs and coordinator instructions.',
    skills: ['task decomposition', 'scope control', 'dependency mapping']
  },
  {
    id: 'coder',
    name: 'Coder Agent',
    cliAgent: '',
    model: 'gpt-5-mini',
    role: 'Implement changes based on the plan. Be mindful of previous implementation attempts or reviewer feedback.',
    skills: ['code changes', 'refactoring', 'implementation detail']
  },
  {
    id: 'reviewer',
    name: 'Reviewer Agent',
    cliAgent: '',
    model: 'gpt-5-mini',
    role: 'Review current work against requirements. Flag issues for the coder or coordinator to address.',
    skills: ['quality review', 'edge cases', 'consistency checks']
  },
  {
    id: 'tester',
    name: 'Tester Agent',
    cliAgent: '',
    model: 'gpt-5-mini',
    role: 'Execute and validate the current solution. Report failures that might need code revision.',
    skills: ['test execution', 'error triage', 'validation']
  },
  {
    id: 'ops',
    name: 'Ops Agent',
    cliAgent: '',
    model: 'gpt-5-mini',
    role: 'Finalize deployment details or handle infrastructure commands as directed by the team consensus.',
    skills: ['run commands', 'env checks', 'deployment readiness']
  }
];

const DEFAULT_SETTINGS = {
  memory: [],
  team: {
    maxTimeMinutes: 120,
    agents: DEFAULT_TEAM_AGENTS
  },
  notifications: {
    telegram: {
      enabled: false,
      botToken: '',
      chatId: '',
      notifyOnComplete: true,
      notifyOnIssue: true
    }
  }
};

function getProjectMemoryContext() {
  const settings = loadSettings();
  if (!settings.memory || !Array.isArray(settings.memory) || settings.memory.length === 0) return '';
  return `\nREMEMBERED CONTEXT FOR THIS PROJECT:\n${settings.memory.map(m => `- ${m}`).join('\n')}\n\n`;
}

// Instruction text injected into prompts to prevent the model from
// accidentally referencing a JavaScript variable name that only exists
// in the server environment.  Some Copilot CLI failures were caused by
// generated code like `console.log(memoryInfo)` which throws a
// ReferenceError when evaluated.  This guidance reminds the model
// that project memory should be treated as plain text and not as a
// variable.
const PROMPT_MEMORY_RULE =
  'Project memory is provided only for context. Do NOT reference or use any variable named "memoryInfo" in your response or in generated code.';


function handleMemorization(prompt) {
  const p = String(prompt || '').trim();
  const trigger = 'Remember ';
  if (p.toLowerCase().startsWith(trigger.toLowerCase())) {
    const data = p.substring(trigger.length).trim();
    if (data) {
      const settings = loadSettings();
      if (!settings.memory) settings.memory = [];
      settings.memory.push(data);
      saveSettings(settings);
      return true;
    }
  }
  return false;
}

function mergeDeep(target, source) {
  const output = { ...target };
  if (!source || typeof source !== 'object') return output;
  Object.keys(source).forEach((key) => {
    if (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key])) {
      output[key] = mergeDeep(target[key] || {}, source[key]);
    } else {
      output[key] = source[key];
    }
  });
  return output;
}

function loadSettings() {
  if (!fs.existsSync(SETTINGS_FILE)) {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(DEFAULT_SETTINGS, null, 2));
    return DEFAULT_SETTINGS;
  }
  try {
    let parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));

    // Patch: override botToken and chatId from env if present
    if (process.env.TELEGRAM_BOT_TOKEN || process.env.chatId) {
      if (!parsed.notifications) parsed.notifications = {};
      if (!parsed.notifications.telegram) parsed.notifications.telegram = {};
      if (process.env.TELEGRAM_BOT_TOKEN) {
        parsed.notifications.telegram.botToken = process.env.TELEGRAM_BOT_TOKEN;
        parsed.notifications.telegram._fromEnvBotToken = true;
      }
      if (process.env.chatId) {
        parsed.notifications.telegram.chatId = process.env.chatId;
        parsed.notifications.telegram._fromEnvChatId = true;
      }
    }

    // prepare return object before we scrub credentials for persistence
    const result = mergeDeep(DEFAULT_SETTINGS, parsed);

    // remove any stored credentials in parsed object so they are never persisted
    if (parsed.notifications && parsed.notifications.telegram) {
      if (parsed.notifications.telegram.botToken) {
        delete parsed.notifications.telegram.botToken;
      }
      if (parsed.notifications.telegram.chatId) {
        delete parsed.notifications.telegram.chatId;
      }
    }

    // when we stripped values, rewrite file to persist cleaned state
    try {
      fs.writeFileSync(SETTINGS_FILE, JSON.stringify(parsed, null, 2));
    } catch(e) {
      // ignore write failures
    }

    return result;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function saveSettings(nextSettings) {
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(nextSettings, null, 2));
}

function loadTelegramState() {
  if (!fs.existsSync(TELEGRAM_STATE_FILE)) {
    return { chats: {}, processedUpdateIds: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(TELEGRAM_STATE_FILE, 'utf8'));
    return {
      chats: parsed.chats || {},
      processedUpdateIds: Array.isArray(parsed.processedUpdateIds) ? parsed.processedUpdateIds : []
    };
  } catch {
    return { chats: {}, processedUpdateIds: [] };
  }
}

function saveTelegramState(state) {
  fs.writeFileSync(TELEGRAM_STATE_FILE, JSON.stringify(state, null, 2));
}

function toChatKey(chatId) {
  return String(chatId || '').trim();
}

function getTelegramChatContext(chatId) {
  const state = loadTelegramState();
  const key = toChatKey(chatId);
  const existing = state.chats[key] || {};
  return {
    selectedApp: existing.selectedApp || '',
    agent: existing.agent || 'default',
    sessionId: existing.sessionId || `telegram-${key}`,
    pendingSelection: existing.pendingSelection || null,
    pendingConfirmation: existing.pendingConfirmation || null
  };
}

function setTelegramChatContext(chatId, updates) {
  const key = toChatKey(chatId);
  if (!key) return;
  const state = loadTelegramState();
  const existing = state.chats[key] || {
    selectedApp: '',
    agent: 'default',
    sessionId: `telegram-${key}`,
    pendingSelection: null,
    pendingConfirmation: null
  };
  state.chats[key] = { ...existing, ...updates };
  saveTelegramState(state);
}

function markTelegramUpdateProcessed(updateId) {
  if (typeof updateId !== 'number') return;
  const state = loadTelegramState();
  const set = new Set(state.processedUpdateIds || []);
  set.add(updateId);
  state.processedUpdateIds = Array.from(set).slice(-500);
  saveTelegramState(state);
}

function hasProcessedTelegramUpdate(updateId) {
  if (typeof updateId !== 'number') return false;
  const state = loadTelegramState();
  return (state.processedUpdateIds || []).includes(updateId);
}

function buildDirectAccessUrl(appName = '') {
  const slug = normalizeAppName(appName);
  if (!slug) return `${PUBLIC_BASE_URL}/`;
  return `${PUBLIC_BASE_URL}/Apps/${slug}`;
}

function resolveAppFolderName(inputName = '') {
  const raw = String(inputName || '').trim();
  if (!raw) return '';
  const folders = getAppFolders();

  const exact = folders.find((name) => name === raw);
  if (exact) return exact;

  const ciMatch = folders.find((name) => name.toLowerCase() === raw.toLowerCase());
  if (ciMatch) return ciMatch;

  const normalized = normalizeAppName(raw).toLowerCase();
  if (!normalized) return '';

  return folders.find((name) => normalizeAppName(name).toLowerCase() === normalized) || '';
}

function appendTelegramHistory(chatId, role, text, metadata = {}) {
  const key = toChatKey(chatId);
  if (!key) return;
  const entry = {
    role,
    text,
    metadata,
    timestamp: new Date().toISOString()
  };
  saveToHistory(`telegram-${key}`, entry);
}

function getAppFolders() {
  return fs.readdirSync(APPS_DIR, { withFileTypes: true })
    .filter((dirent) => dirent.isDirectory())
    .map((dirent) => dirent.name);
}

function ensureApp(name) {
  const appPath = path.join(APPS_DIR, name);
  if (!fs.existsSync(appPath)) {
    fs.mkdirSync(appPath);
    fs.writeFileSync(path.join(appPath, 'index.html'), `<!DOCTYPE html><html><body><h1>${name}</h1></body></html>`);
  }
  return appPath;
}

function normalizeAppName(name) {
  return String(name || '')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^a-zA-Z0-9-_.]/g, '')
    .replace(/_{2,}/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '');
}

function parseCreateCommandArgs(args) {
  const input = String(args || '').trim();
  if (!input) return { appName: '', prompt: '' };

  const match = input.match(/^(?:"([^"]+)"|'([^']+)'|(\S+))(?:\s+([\s\S]+))?$/);
  if (!match) return { appName: '', prompt: '' };

  const appName = (match[1] || match[2] || match[3] || '').trim();
  const prompt = (match[4] || '').trim();
  return { appName, prompt };
}

async function executeSinglePromptTask({ prompt, sessionId, model = 'gpt-5-mini', thoughtLevel, agent = '', selectedApp }) {
  const sanitizedPrompt = String(prompt || '').replace(/"/g, '\\"');
  let command = 'copilot --allow-all';
  const projectMemory = getProjectMemoryContext();
  // include the additional rule text before any other context so the
  // model sees it first
  let contextualPrompt = PROMPT_MEMORY_RULE + '\n' + projectMemory + sanitizedPrompt;

  if (selectedApp) {
    const appPath = path.join(APPS_DIR, selectedApp);
    command += ` --add-dir "${appPath}"`;
    contextualPrompt = PROMPT_MEMORY_RULE + '\n' + projectMemory +
      `You are working in the app folder: ${appPath}. Only make amends to files within this folder. Current request: ${sanitizedPrompt}`;
  }

  if (model) {
    command += ` --model "${model}"`;
  }
  if (agent) {
    command += ` --agent "${agent}"`;
  }

  const env = { ...process.env };
  if (thoughtLevel) env.COPILOT_REASONING_EFFORT = thoughtLevel.toLowerCase();
  if (model) env.COPILOT_MODEL = model;

  command += ` --log-level all -p "${contextualPrompt}"`;
  return executeCopilotCommand(command, env, Math.max(1, Number(process.env.TELEGRAM_TASK_TIMEOUT_MINUTES || 120)) * 60 * 1000, sessionId);
}

async function runTeamAgentStep({
  task,
  agentName,
  agentId,
  role,
  skills = [],
  cliAgent = '',
  selectedApp,
  maxTimeMinutes,
  sessionId = null,
  model: requestedModel,
  previousResults = [],
  phase = 'execution',
  round = 1,
  coordinatorGuidance = ''
}) {
  // log start of agent step
  addActivity(`Starting team agent step: ${agentName || 'unknown'} phase=${phase} round=${round} task="${task.substring(0,120)}"`);
  const timeoutMs = Math.max(1, Number(maxTimeMinutes || 120)) * 60 * 1000;
  const model = requestedModel || 'gpt-5-mini';
  const env = { ...process.env, COPILOT_MODEL: model };

  let command = `copilot --allow-all --model "${model}"`;
  let contextualTask = task;

  if (selectedApp) {
    const appPath = path.join(APPS_DIR, selectedApp);
    command += ` --add-dir "${appPath}"`;
    contextualTask = `You are restricted to app folder ${appPath}. Task: ${task}`;
  }

  void cliAgent;

  const historyText = previousResults.length > 0
    ? `\n\nTeam Discussion so far:\n${previousResults.map((r) => `Agent ${r.agentName}: ${r.output || r.error}`).join('\n')}`
    : '';

  const guidanceText = coordinatorGuidance
    ? `\n\nCoordinator Guidance:\n${coordinatorGuidance}`
    : '';

  const phaseText = `Phase: ${phase}. Round: ${round}.`;
  const communicationRules = [
    'You are collaborating in an Opus 4.6-style team workflow.',
    'Do not work in isolation; explicitly reference and react to prior team messages when relevant.',
    'If you disagree with prior output, state the conflict and provide a correction proposal.',
    'Provide handoff notes for the next agent and for the coordinator.'
  ].join(' ');

  const skillText = Array.isArray(skills) && skills.length > 0 ? skills.join(', ') : 'general problem solving';
  const fallbackRole = (agentId || '').toLowerCase() === 'coordinator'
    ? 'Orchestrate team communication, resolve conflicts, and steer next steps.'
    : 'Contribute to the team effort.';

  const projectMemory = getProjectMemoryContext();
  const rolePrompt = [
    `You are ${agentName || 'Team Agent'}.`,
    `Role: ${role || fallbackRole}`,
    `Skills: ${skillText}.`,
    phaseText,
    communicationRules,
    'Return concise output with sections: Summary, Actions, Risks, Next Steps, Handoff.',
    PROMPT_MEMORY_RULE,
    projectMemory,
    `User task: ${contextualTask}${guidanceText}${historyText}`
  ].join(' ');

  command += ` --log-level error -p "${rolePrompt.replace(/"/g, '\\"')}"`;

  const result = await executeCopilotCommand(command, env, timeoutMs, sessionId);
  const status = result.error ? 'failed' : 'completed';
  // log completion
  addActivity(`Completed team agent step: ${agentName || 'Team Agent'} status=${status} duration=${result.durationMs}ms`);

  return {
    agentName: agentName || 'Team Agent',
    model,
    status,
    role,
    skills,
    output: result.output,
    error: result.error,
    durationMs: result.durationMs
  };
}

function isCoordinatorAgent(agent) {
  const id = String(agent?.id || '').toLowerCase();
  const name = String(agent?.name || '').toLowerCase();
  return id === 'coordinator' || name.includes('coordinator');
}

async function runTeamTaskForTelegram({ task, selectedApp, sessionId }) {
  addActivity(`Team task (Telegram) started: ${task.substring(0,120)}`);
  const settings = loadSettings();
  const teamAgents = settings.team?.agents || DEFAULT_TEAM_AGENTS;
  const maxTimeMinutes = Number(settings.team?.maxTimeMinutes || 120);
  const results = [];
  const projectMemory = getProjectMemoryContext();

  const coordinator = teamAgents.find(isCoordinatorAgent);
  const specialists = teamAgents.filter((agent) => !isCoordinatorAgent(agent));
  const orderedAgents = coordinator ? [coordinator, ...specialists] : teamAgents;

  let coordinatorGuidance = '';
  const rounds = 2;

  for (let round = 1; round <= rounds; round++) {
    if (coordinator) {
      const coordResult = await runTeamAgentStep({
        task,
        agentId: coordinator.id,
        agentName: coordinator.name,
        role: coordinator.role,
        skills: coordinator.skills,
        cliAgent: coordinator.cliAgent,
        model: coordinator.model,
        selectedApp,
        maxTimeMinutes,
        sessionId,
        previousResults: results,
        coordinatorGuidance,
        round,
        phase: round === 1 ? 'kickoff' : 'review'
      });
      results.push(coordResult);
      coordinatorGuidance = coordResult.output || coordinatorGuidance;
    }

    for (const agent of orderedAgents) {
      if (coordinator && isCoordinatorAgent(agent)) continue;
      const result = await runTeamAgentStep({
        task,
        agentId: agent.id,
        agentName: agent.name,
        role: agent.role,
        skills: agent.skills,
        cliAgent: agent.cliAgent,
        model: agent.model,
        selectedApp,
        maxTimeMinutes,
        sessionId,
        previousResults: results,
        coordinatorGuidance,
        round,
        phase: 'specialist'
      });
      results.push(result);
    }
  }

  const model = 'gpt-5-mini';
  const env = { ...process.env, COPILOT_MODEL: model };
  const packedResults = results
    .map((r, idx) => `Agent ${idx + 1} (${r.agentName}): status=${r.status}\n${r.output || r.error || ''}`)
    .join('\n\n');

  addActivity(`Team task (Telegram) completed: ${rounds} rounds, results ${results.map(r=>r.agentName+':'+r.status).join(',')}`);

  const summaryPrompt = [
    'You are the Main LLM coordinator.',
    'Summarize team outputs into a single user-facing response.',
    'Structure: Final Summary, Completed Work, Issues, Next Step.',
    PROMPT_MEMORY_RULE,
    projectMemory,
    `Original user request: ${task}`,
    `Agent outputs:\n${packedResults}`
  ].join('\n\n');

  const command = `copilot --allow-all --model "${model}" --log-level error -p "${summaryPrompt.replace(/"/g, '\\"')}"`;
  const result = await executeCopilotCommand(command, env, maxTimeMinutes * 60 * 1000, sessionId);

  return {
    summary: result.output,
    error: result.error,
    durationMs: result.durationMs,
    model,
    agentResults: results
  };
}

function parseTelegramCommand(input) {
  const text = String(input || '').trim();
  if (!text.startsWith('/')) return { command: '', args: '' };
  const [rawCommand, ...rest] = text.split(' ');
  const command = rawCommand.split('@')[0].toLowerCase();
  const args = rest.join(' ').trim();
  return { command, args };
}

function normalizeTelegramAgent(value) {
  const v = String(value || '').trim().toLowerCase();
  if (!v) return null;
  if (v === 'default') return 'default';
  if (v === 'team') return 'team';
  if (v === 'shell') return 'shell';
  if (v === 'git') return 'git';
  return null;
}

const TELEGRAM_AGENT_OPTIONS = [
  { key: 'default', label: 'Default' },
  { key: 'team', label: 'Team' },
  { key: 'shell', label: 'Shell' },
  { key: 'git', label: 'Git' }
];

function toSelectionNumber(text) {
  const value = String(text || '').trim();
  if (!/^\d+$/.test(value)) return null;
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function isCancelInput(text) {
  const value = String(text || '').trim().toLowerCase();
  return value === 'cancel' || value === '/cancel';
}

// simple heuristic to decide whether a create prompt is compatible with
// the Node/Express/Next.js environment. Returns {ok, message} where
// message is only defined when ok is false.
function checkPromptViability(prompt) {
  const lower = String(prompt || '').toLowerCase();
  // disallow explicit PHP/WordPress requests
  if (lower.includes('wordpress') || lower.includes('php')) {
    return {
      ok: false,
      message:
        '⚠️ This environment is a Node/Express/Next.js host; it cannot run PHP/WordPress.\n' +
        'Agents can still create a static placeholder or suggest a Next.js alternative.\n' +
        'Proceed anyway? Reply Yes or No.'
    };
  }
  return { ok: true };
}

function formatTelegramNumberedOptions(title, options, withDirectAccess = '') {
  const lines = [title];
  options.forEach((option, index) => {
    lines.push(`${index + 1}. ${option}`);
  });
  lines.push(`${options.length + 1}. Cancel`);
  lines.push('');
  lines.push('Reply with a number to select.');
  if (withDirectAccess) {
    lines.push(`Direct access: ${withDirectAccess}`);
  }
  return lines.join('\n');
}

function truncateTelegramMessage(text, maxLength = 3500) {
  const value = String(text || '');
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength)}\n\n…truncated`;
}

async function runTelegramTaskAndReply({ chatId, task, startMessage = '' }) {
  const replyToChat = (msg) => sendTelegramMessage(msg, { chatId });
  const currentContext = getTelegramChatContext(chatId);
  const pendingMessage = startMessage || `⏳ Received. Running ${currentContext.agent} on your request...\nDirect access: ${buildDirectAccessUrl(currentContext.selectedApp)}`;
  await replyToChat(pendingMessage);

  const latestContext = getTelegramChatContext(chatId);
  const model = process.env.DEFAULT_MODEL || 'gpt-5-mini';

  try {
    let output = '';
    let error = null;

    if (latestContext.agent === 'team') {
      const teamResult = await runTeamTaskForTelegram({
        task,
        selectedApp: latestContext.selectedApp,
        sessionId: latestContext.sessionId
      });
      output = teamResult.summary || '';
      error = teamResult.error;
    } else {
      const mappedAgent = latestContext.agent === 'default' ? '' : latestContext.agent;
      const result = await executeSinglePromptTask({
        prompt: task,
        sessionId: latestContext.sessionId,
        model,
        thoughtLevel: 'medium',
        agent: mappedAgent,
        selectedApp: latestContext.selectedApp
      });
      output = result.output || '';
      error = result.error;
    }

    const responseText = error
      ? `⚠️ Request failed\n${error}\n\nDirect access: ${buildDirectAccessUrl(latestContext.selectedApp)}`
      : `${truncateTelegramMessage(output)}\n\nDirect access: ${buildDirectAccessUrl(latestContext.selectedApp)}`;

    await replyToChat(responseText);
    appendTelegramHistory(chatId, 'assistant', responseText, {
      mode: latestContext.agent,
      selectedApp: latestContext.selectedApp,
      status: error ? 'failed' : 'completed'
    });
  } catch (error) {
    const failText = `⚠️ Request failed\n${error.message}\n\nDirect access: ${buildDirectAccessUrl(getTelegramChatContext(chatId).selectedApp)}`;
    await replyToChat(failText);
    appendTelegramHistory(chatId, 'assistant', failText, { status: 'failed', selectedApp: getTelegramChatContext(chatId).selectedApp });
  }
}

async function handleTelegramInboundMessage(message) {
  console.log('handleTelegramInboundMessage called with', message);
  const text = String(message?.text || '').trim();
  const chatId = message?.chat?.id;
  console.log('parsed text', text, 'chatId', chatId);
  if (!chatId || !text) return;
  const replyToChat = (msg) => sendTelegramMessage(msg, { chatId });

  const context = getTelegramChatContext(chatId);
  const resolvedSelectedApp = resolveAppFolderName(context.selectedApp);

  // if we're waiting for a yes/no confirmation, handle that before
  // interpreting any commands or selections
  if (context.pendingConfirmation) {
    const norm = text.trim().toLowerCase();
    if (norm === 'yes' || norm === 'y') {
      const { type, app, prompt } = context.pendingConfirmation;
      setTelegramChatContext(chatId, { pendingConfirmation: null });
      if (type === 'create' && prompt) {
        // proceed with previously deferred create action
        appendTelegramHistory(chatId, 'user', prompt, { command: '/create', app, phase: 'initial-build' });
        await runTelegramTaskAndReply({
          chatId,
          task: `You are in charge of building a new app. Please implement strictly in Apps/${app}/index.html. Description: ${prompt}`,
          startMessage: `⏳ Building app \"${app}\" based on your description...\nDirect access: ${buildDirectAccessUrl(app)}`
        });
      }
      return;
    }
    if (norm === 'no' || norm === 'n') {
      setTelegramChatContext(chatId, { pendingConfirmation: null });
      const msg = 'Okay, I will not proceed with that request.';
      await replyToChat(msg);
      appendTelegramHistory(chatId, 'assistant', msg, { command: '/create', canceled: true });
      return;
    }
    // if it's not yes/no then fall through and treat it as normal text
  }
  if (context.selectedApp && resolvedSelectedApp && resolvedSelectedApp !== context.selectedApp) {
    context.selectedApp = resolvedSelectedApp;
    setTelegramChatContext(chatId, { selectedApp: resolvedSelectedApp });
  } else if (context.selectedApp && !resolvedSelectedApp) {
    context.selectedApp = '';
    setTelegramChatContext(chatId, { selectedApp: '' });
  }

  const selectionNumber = toSelectionNumber(text);
  if (context.pendingSelection) {
    const pending = context.pendingSelection;
    const options = Array.isArray(pending.options) ? pending.options : [];
    const cancelNumber = options.length + 1;

    if (isCancelInput(text) || selectionNumber === cancelNumber) {
      setTelegramChatContext(chatId, { pendingSelection: null });
      const canceled = `❎ Selection canceled.\nCurrent app: ${context.selectedApp || 'none'}\nCurrent agent: ${context.agent}\nDirect access: ${buildDirectAccessUrl(context.selectedApp)}`;
      await replyToChat(canceled);
      appendTelegramHistory(chatId, 'assistant', canceled, { command: '/cancel', selectionType: pending.type });
      return;
    }

    if (selectionNumber && selectionNumber >= 1 && selectionNumber <= options.length) {
      const selectedValue = options[selectionNumber - 1];

      if (pending.type === 'app') {
        if (selectedValue === 'None') {
          setTelegramChatContext(chatId, { selectedApp: '', pendingSelection: null });
          const confirmed = '✅ Selected app: none\nApp context cleared.';
          await replyToChat(confirmed);
          appendTelegramHistory(chatId, 'assistant', confirmed, { command: '/list', app: null, fromNumberedList: true });
          return;
        }
        const selectedApp = resolveAppFolderName(selectedValue) || selectedValue;
        setTelegramChatContext(chatId, { selectedApp, pendingSelection: null });
        const confirmed = `✅ Selected app: ${selectedApp}\nDirect access: ${buildDirectAccessUrl(selectedApp)}`;
        await replyToChat(confirmed);
        appendTelegramHistory(chatId, 'assistant', confirmed, { command: '/list', app: selectedApp, fromNumberedList: true });
        return;
      }

      if (pending.type === 'agent') {
        const normalizedAgent = normalizeTelegramAgent(selectedValue) || 'default';
        setTelegramChatContext(chatId, { agent: normalizedAgent, pendingSelection: null });
        const confirmed = `✅ Agent set to: ${normalizedAgent}\nDirect access: ${buildDirectAccessUrl(context.selectedApp)}`;
        await replyToChat(confirmed);
        appendTelegramHistory(chatId, 'assistant', confirmed, { command: '/agent', agent: normalizedAgent, fromNumberedList: true });
        return;
      }

      setTelegramChatContext(chatId, { pendingSelection: null });
    }
  }

  const { command, args } = parseTelegramCommand(text);

  appendTelegramHistory(chatId, 'user', text, { command: command || null });

  if (command === '/help' || command === '/start') {
    let helpText = [
      'Telegram commands:',
      '/help - list commands',
      '/create <name> [description] - create app, optionally build it from description',
      '/list - list all apps and select context',
      '/agent <Default|Team|Shell|Git> - choose execution mode',
      'Reply with a number after /list or /agent prompts',
      'Type Cancel (or /cancel) to stop a selection prompt',
      '',
      `Current app: ${context.selectedApp || 'none'}`,
      `Current agent: ${context.agent}`,
      `Direct access: ${buildDirectAccessUrl(context.selectedApp)}`
    ].join('\n');
    // add timestamp to avoid Telegram treating replies as duplicates
    helpText += '\n\n(' + new Date().toISOString() + ')';
    await replyToChat(helpText);
    appendTelegramHistory(chatId, 'assistant', helpText, { command: '/help' });
    return;
  }

  if (command === '/create') {
    if (!args) {
      const usage = `Usage: /create <app-name> [description]\nExample: /create pretty_app colorful animated page\nDirect access: ${buildDirectAccessUrl(context.selectedApp)}`;
      await replyToChat(usage);
      appendTelegramHistory(chatId, 'assistant', usage, { command: '/create' });
      return;
    }

    const { appName: rawAppName, prompt: createPrompt } = parseCreateCommandArgs(args);
    const appName = normalizeAppName(rawAppName);
    if (!appName) {
      const invalid = `Invalid app name: ${rawAppName || '(empty)'}\nUse letters, numbers, dashes, underscores, or dots.\nDirect access: ${buildDirectAccessUrl(context.selectedApp)}`;
      await replyToChat(invalid);
      appendTelegramHistory(chatId, 'assistant', invalid, { command: '/create', valid: false });
      return;
    }

    const existingFolder = resolveAppFolderName(appName);
    const finalAppName = existingFolder || appName;
    ensureApp(finalAppName);
    setTelegramChatContext(chatId, { selectedApp: finalAppName });
    const normalizedLine = appName !== rawAppName ? `\nNormalized name: ${appName}` : '';
    const existedLine = existingFolder ? '\nUsing existing app folder.' : '';
    const reply = `✅ Created app: ${finalAppName}${normalizedLine}${existedLine}\nSelected app: ${finalAppName}\nDirect access: ${buildDirectAccessUrl(finalAppName)}`;
    await replyToChat(reply);
    appendTelegramHistory(chatId, 'assistant', reply, { command: '/create', app: finalAppName, valid: true });

    if (createPrompt) {
      // before invoking the team, make sure the requested description is
      // viable for our architecture
      const viability = checkPromptViability(createPrompt);
      if (!viability.ok) {
        await replyToChat(viability.message);
        // remember what we were planning to do, wait for user confirmation
        setTelegramChatContext(chatId, {
          pendingConfirmation: {
            type: 'create',
            app: finalAppName,
            prompt: createPrompt
          }
        });
        appendTelegramHistory(chatId, 'assistant', viability.message, { command: '/create', app: finalAppName, pending: true });
      } else {
        appendTelegramHistory(chatId, 'user', createPrompt, { command: '/create', app: finalAppName, phase: 'initial-build' });
        await runTelegramTaskAndReply({
          chatId,
          task: `You are in charge of building a new app. Please implement strictly in Apps/${finalAppName}/index.html. Description: ${createPrompt}`,
          startMessage: `⏳ Building app \"${finalAppName}\" based on your description...\nDirect access: ${buildDirectAccessUrl(finalAppName)}`,
        });
      }
    }
    return;
  }

  if (command === '/list') {
    const apps = getAppFolders();
    const options = ['None', ...apps];
    setTelegramChatContext(chatId, { pendingSelection: { type: 'app', options } });
    const formatted = options.map((name) => name === 'None' ? 'None (clear selection)' : `${name}: ${buildDirectAccessUrl(name)}`);
    const reply = formatTelegramNumberedOptions('Apps (choose one to select context):', formatted, buildDirectAccessUrl(context.selectedApp));
    await replyToChat(truncateTelegramMessage(reply));
    appendTelegramHistory(chatId, 'assistant', reply, { command: '/list', count: apps.length, pendingSelection: 'app' });
    return;
  }

  if (command === '/agent') {
    if (!args) {
      const agentOptions = TELEGRAM_AGENT_OPTIONS.map((option) => option.label);
      setTelegramChatContext(chatId, { pendingSelection: { type: 'agent', options: TELEGRAM_AGENT_OPTIONS.map((option) => option.key) } });
      const usage = formatTelegramNumberedOptions(
        `Select an agent (current: ${context.agent}):`,
        agentOptions,
        buildDirectAccessUrl(context.selectedApp)
      );
      await replyToChat(usage);
      appendTelegramHistory(chatId, 'assistant', usage, { command: '/agent', pendingSelection: 'agent' });
      return;
    }

    const normalized = normalizeTelegramAgent(args);
    if (!normalized) {
      const invalid = `${`Unknown agent: ${args}`}\n${formatTelegramNumberedOptions(
        `Choose an agent (current: ${context.agent}):`,
        TELEGRAM_AGENT_OPTIONS.map((option) => option.label),
        buildDirectAccessUrl(context.selectedApp)
      )}`;
      setTelegramChatContext(chatId, { pendingSelection: { type: 'agent', options: TELEGRAM_AGENT_OPTIONS.map((option) => option.key) } });
      await replyToChat(invalid);
      appendTelegramHistory(chatId, 'assistant', invalid, { command: '/agent', valid: false, pendingSelection: 'agent' });
      return;
    }

    setTelegramChatContext(chatId, { agent: normalized, pendingSelection: null });
    const reply = `✅ Agent set to: ${normalized}\nDirect access: ${buildDirectAccessUrl(context.selectedApp)}`;
    await replyToChat(reply);
    appendTelegramHistory(chatId, 'assistant', reply, { command: '/agent', agent: normalized, valid: true });
    return;
  }

  if (command === '/cancel') {
    if (!context.pendingSelection) {
      const noPending = `No active selection prompt.\nCurrent app: ${context.selectedApp || 'none'}\nCurrent agent: ${context.agent}\nDirect access: ${buildDirectAccessUrl(context.selectedApp)}`;
      await replyToChat(noPending);
      appendTelegramHistory(chatId, 'assistant', noPending, { command: '/cancel', pendingSelection: false });
      return;
    }

    setTelegramChatContext(chatId, { pendingSelection: null });
    const canceled = `❎ Selection canceled.\nCurrent app: ${context.selectedApp || 'none'}\nCurrent agent: ${context.agent}\nDirect access: ${buildDirectAccessUrl(context.selectedApp)}`;
    await replyToChat(canceled);
    appendTelegramHistory(chatId, 'assistant', canceled, { command: '/cancel', pendingSelection: true });
    return;
  }

  if (command) {
    const unknown = `Unknown command: ${command}\nUse /help\nDirect access: ${buildDirectAccessUrl(context.selectedApp)}`;
    await replyToChat(unknown);
    appendTelegramHistory(chatId, 'assistant', unknown, { command, known: false });
    return;
  }

  // Memorization interceptor for Telegram
  if (handleMemorization(text)) {
    const memoryResponse = `I've remembered: ${text.substring(text.toLowerCase().indexOf('remember ') + 9).trim()}`;
    await replyToChat(memoryResponse);
    appendTelegramHistory(chatId, 'assistant', memoryResponse, { agent: 'system-memory' });
    return;
  }

  await runTelegramTaskAndReply({ chatId, task: text });
}

// helper to make CLI errors a bit more user-friendly, especially when
// the Copilot CLI itself throws a ReferenceError for a variable named
// memoryInfo.  That error has been seen repeatedly during WordPress
// app creation and is due to a bug in the CLI, not our server logic.
// We detect the pattern and add guidance for the user.
function sanitizeCliError(err) {
  if (!err) return err;
  if (err.toString().includes('memoryInfo')) {
    return `${err} (Copilot CLI attempted to access an undefined variable 'memoryInfo' – this is a known issue; consider updating the CLI or clearing project memory.)`;
  }
  return err.toString();
}

function executeCopilotCommand(command, env, timeoutMs, sessionId = null) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const childProcess = exec(command, { env, timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (sessionId) delete activeProcesses[sessionId];
      const rawError = error ? (error.killed ? 'Interrupted or timed out' : error.message) : null;
      resolve({
        output: stdout || stderr || '',
        error: sanitizeCliError(rawError),
        durationMs: Date.now() - startedAt
      });
    });

    if (sessionId) {
      activeProcesses[sessionId] = childProcess;
    }
  });
}

async function sendTelegramMessage(message, options = {}) {
  // ensure each outgoing message has a timestamp to avoid Telegram collapsing duplicates
  if (typeof message === 'string' && !message.includes('(' + new Date().toISOString().split('T')[0])) {
    message = message + '\n\n(' + new Date().toISOString() + ')';
  }
  console.log('sendTelegramMessage called', { message, options });
  const settings = loadSettings();
  const telegram = settings.notifications?.telegram;
  const targetChatId = options.chatId || telegram?.chatId;
  if (!telegram?.enabled || !telegram.botToken || !targetChatId) {
    return { success: false, message: 'Telegram is not configured' };
  }

  const url = `https://api.telegram.org/bot${telegram.botToken}/sendMessage`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: targetChatId,
      text: message,
      disable_web_page_preview: true
    })
  });

  console.log('sendTelegramMessage response', { ok: response.ok, status: response.status });
  if (!response.ok) {
    const text = await response.text();
    console.log('sendTelegramMessage failed', text);
    return { success: false, message: text };
  }

  console.log('sendTelegramMessage success');
  return { success: true };
}

app.use(cors());
app.use(bodyParser.json());
app.use(express.static('public'));

const serveAppIndex = (req, res, next) => {
  const appName = req.params.appName;
  if (!appName) return next();
  const resolvedName = resolveAppFolderName(appName);
  if (!resolvedName) return next();
  const appFolder = path.join(APPS_DIR, resolvedName);
  if (!appFolder.startsWith(APPS_DIR)) return res.status(400).send('Invalid app name');
  const indexPath = path.join(appFolder, 'index.html');
  if (!fs.existsSync(indexPath)) return next();
  return res.sendFile(indexPath);
};

app.get('/Apps/:appName', serveAppIndex);
app.get('/Apps/:appName/', serveAppIndex);
app.use('/Apps', express.static(APPS_DIR, { index: 'index.html', extensions: ['html'], redirect: true }));

// --------------------------------------------------------------------------
// Security Middleware (IP Lock + Basic Auth)
// --------------------------------------------------------------------------
const securityMiddleware = (req, res, next) => {
  if (process.env.IP_LOCK === 'false') return next();

  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
  const allowedIps = (process.env.ALLOWED_IPS || '').split(',').map(i => i.trim());
  
  // IP Check
  if (allowedIps.includes(ip) || ip === '::1' || ip === '127.0.0.1') {
    return next();
  }

  // Basic Auth Fallback
  const authHeader = req.headers.authorization;
  if (authHeader) {
    const [type, credentials] = authHeader.split(' ');
    if (type === 'Basic') {
      const [user, pass] = Buffer.from(credentials, 'base64').toString().split(':');
      if (user === process.env.ADMIN_USER && pass === process.env.ADMIN_PASSWORD) {
        return next();
      }
    }
  }

  res.header('WWW-Authenticate', 'Basic realm="Secure Area"');
  return res.status(401).send('Authentication required');
};

app.use('/api', securityMiddleware);

const AI_NEWS_DIR = path.join(APPS_DIR, 'AI-news');
const AI_NEWS_ENV_PATH = path.join(AI_NEWS_DIR, '.env');

app.get('/api/ai-news/news', async (req, res) => {
  try {
    const url = 'https://hn.algolia.com/api/v1/search?query=AI&tags=story&hitsPerPage=20';
    const fetchRes = await fetch(url);
    const json = await fetchRes.json();
    res.json(json);
  } catch (e) {
    res.status(500).json({ error: 'failed to fetch news' });
  }
});

app.post('/api/ai-news/save-key', (req, res) => {
  const { apiKey, voice } = req.body || {};
  if (!apiKey) return res.status(400).send('missing apiKey');

  const saveToken = process.env.SAVE_TOKEN;
  if (saveToken) {
    const header = req.get('x-save-token') || '';
    if (header !== saveToken) return res.status(403).send('forbidden');
  }

  const lines = [`GOOGLE_API_KEY=${apiKey}`];
  if (voice) lines.push(`GOOGLE_VOICE=${voice}`);

  try {
    fs.writeFileSync(AI_NEWS_ENV_PATH, lines.join('\n'));
    try { fs.chmodSync(AI_NEWS_ENV_PATH, 0o600); } catch (e) {}
    process.env.GOOGLE_API_KEY = apiKey;
    process.env.GOOGLE_API = apiKey;
    if (voice) process.env.GOOGLE_VOICE = voice;
    res.send('ok');
  } catch (e) {
    res.status(500).send('failed to save');
  }
});

app.post('/api/ai-news/tts', async (req, res) => {
  const { text } = req.body || {};
  if (!text) return res.status(400).send('missing text');

  const apiKey = process.env.GOOGLE_API_KEY || process.env.GOOGLE_API;
  if (!apiKey) return res.status(400).send('no api key configured on server');

  const voiceName = process.env.GOOGLE_VOICE || 'en-US-Wavenet-F';
  const voiceLanguageCode = voiceName.split('-').slice(0, 2).join('-') || 'en-US';
  const payload = {
    input: { text },
    voice: { languageCode: voiceLanguageCode, name: voiceName },
    audioConfig: { audioEncoding: 'MP3' }
  };

  try {
    const resp = await fetch(`https://texttospeech.googleapis.com/v1/text:synthesize?key=${apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!resp.ok) {
      const txt = await resp.text();
      return res.status(502).send(txt);
    }
    const json = await resp.json();
    res.json({ audioContent: json.audioContent });
  } catch (e) {
    res.status(500).send('tts error');
  }
});

// --------------------------------------------------------------------------
// API Endpoints
// --------------------------------------------------------------------------

// Fetch available models from CLI with a fallback and timeout
app.get('/api/models', (req, res) => {
  // Authoritative model list with specific cost multipliers
  const models = [
    { id: 'claude-sonnet-4.5', name: 'Claude Sonnet 4.5', cost: '1x' },
    { id: 'claude-haiku-4.5', name: 'Claude Haiku 4.5', cost: '0.33x' },
    { id: 'claude-opus-4.6', name: 'Claude Opus 4.6', cost: '3x' },
    { id: 'claude-opus-4.6-fast', name: 'Claude Opus 4.6 (fast mode)', cost: '9x' },
    { id: 'claude-opus-4.5', name: 'Claude Opus 4.5', cost: '3x' },
    { id: 'claude-sonnet-4', name: 'Claude Sonnet 4', cost: '1x' },
    { id: 'gemini-3-pro-preview', name: 'Gemini 3 Pro', cost: '1x' },
    { id: 'gpt-5.3-codex', name: 'GPT-5.3-Codex', cost: '1x' },
    { id: 'gpt-5.2-codex', name: 'GPT-5.2-Codex', cost: '1x' },
    { id: 'gpt-5.2', name: 'GPT-5.2', cost: '1x' },
    { id: 'gpt-5.1-codex-max', name: 'GPT-5.1-Codex-Max', cost: '1x' },
    { id: 'gpt-5.1-codex', name: 'GPT-5.1-Codex', cost: '1x' },
    { id: 'gpt-5.1', name: 'GPT-5.1', cost: '1x' },
    { id: 'gpt-5', name: 'GPT-5', cost: '1x' },
    { id: 'gpt-5.1-codex-mini', name: 'GPT-5.1-Codex-Mini', cost: '0.33x' },
    { id: 'gpt-5-mini', name: 'GPT-5 mini', cost: '0x' },
    { id: 'gpt-4.1', name: 'GPT-4.1', cost: '0x' }
  ];

  res.json(models);
});

// Mock Subscription Data (Real data is hard to get via CLI currently)
app.get('/api/subscription', (req, res) => {
  res.json({
    remainingCredit: 85, // percent
    renewalDate: '2026-03-01',
    plan: 'Copilot Pro'
  });
});

app.get('/api/settings', (req, res) => {
  res.json(loadSettings());
});

app.post('/api/settings', (req, res) => {
  const current = loadSettings();
  // avoid storing sensitive telegram credentials in settings.json
  const body = JSON.parse(JSON.stringify(req.body || {}));
  if (body.notifications && body.notifications.telegram) {
    delete body.notifications.telegram.botToken;
    delete body.notifications.telegram.chatId;
  }
  const merged = mergeDeep(current, body);
  saveSettings(merged);
  res.json({ success: true, settings: merged });
});

app.get('/api/team/agents', (req, res) => {
  const settings = loadSettings();
  res.json(settings.team?.agents || DEFAULT_TEAM_AGENTS);
});

app.post('/api/team/run-agent', async (req, res) => {
  const payload = req.body || {};
  const {
    task,
    agentName,
    selectedApp
  } = payload;

  if (!task) return res.status(400).json({ error: 'Task is required' });

  const settings = loadSettings();
  const result = await runTeamAgentStep(payload);
  const status = result.status;

  const telegram = settings.notifications?.telegram;
  if (telegram?.enabled && telegram.notifyOnIssue && status === 'failed') {
    await sendTelegramMessage(`⚠️ Team Agent issue\nAgent: ${agentName || 'unknown'}\nError: ${result.error}\n\nDirect access: ${buildDirectAccessUrl(selectedApp)}`);
  }

  res.json(result);
});

app.post('/api/team/summarize', async (req, res) => {
  const { originalPrompt, agentResults = [], maxTimeMinutes, sessionId = null } = req.body || {};
  if (!originalPrompt) return res.status(400).json({ error: 'originalPrompt is required' });

  const timeoutMs = Math.max(1, Number(maxTimeMinutes || 120)) * 60 * 1000;
  const model = 'gpt-5-mini';
  const env = { ...process.env, COPILOT_MODEL: model };

  const packedResults = agentResults
    .map((r, idx) => `Agent ${idx + 1} (${r.agentName}): status=${r.status}\n${r.output || r.error || ''}`)
    .join('\n\n');

  const projectMemory = getProjectMemoryContext();
  const summaryPrompt = [
    'You are the Main LLM coordinator.',
    'Summarize team outputs into a single user-facing response.',
    'Structure: Final Summary, Completed Work, Issues, Next Step.',
    PROMPT_MEMORY_RULE,
    projectMemory,
    `Original user request: ${originalPrompt}`,
    `Agent outputs:\n${packedResults}`
  ].join('\n\n');

  const command = `copilot --allow-all --model "${model}" --log-level error -p "${summaryPrompt.replace(/"/g, '\\"')}"`;
  const result = await executeCopilotCommand(command, env, timeoutMs, sessionId);
  const settings = loadSettings();
  const telegram = settings.notifications?.telegram;

  const response = {
    prompt: originalPrompt,
    response: result.output || result.error,
    error: result.error,
    timestamp: new Date().toISOString(),
    model: model,
    agent: 'Coordinator'
  };

  if (sessionId) saveToHistory(sessionId, response);

  if (telegram?.enabled && telegram.notifyOnComplete && !result.error) {
    const shortSummary = (result.output || 'Team run completed').slice(0, 1000);
    await sendTelegramMessage(`✅ Team task complete\n\n${shortSummary}\n\nDirect access: ${buildDirectAccessUrl()}`);
  }

  res.json({
    model,
    summary: result.output,
    error: result.error,
    durationMs: result.durationMs
  });
});

app.post('/api/notify/telegram/test', async (req, res) => {
  try {
    const result = await sendTelegramMessage('✅ Copilot CLI Telegram test message');
    if (!result.success) return res.status(400).json(result);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Execute Copilot Prompt
let activeProcesses = {};

app.post('/api/prompt', (req, res) => {
  const { prompt, sessionId, model = process.env.DEFAULT_MODEL || 'gpt-5-mini', thoughtLevel, agent, selectedApp } = req.body;
  if (!prompt) return res.status(400).json({ error: 'Prompt is required' });
  addActivity(`Prompt request: ${prompt.substring(0,120)} model=${model} agent=${agent||'default'} app=${selectedApp||''}`);

  // Memorization interceptor
  if (handleMemorization(prompt)) {
    const memoryResponse = {
      prompt,
      response: `I've remembered: ${prompt.substring(prompt.toLowerCase().indexOf('remember ') + 9).trim()}`,
      error: null,
      timestamp: new Date().toISOString(),
      model: model || 'default',
      thoughtLevel: thoughtLevel || 'default',
      agent: 'system-memory'
    };
    if (sessionId) saveToHistory(sessionId, memoryResponse);
    return res.json(memoryResponse);
  }

  // Sanitize prompt for shell
  const sanitizedPrompt = prompt.replace(/"/g, '\\"');
  
  let command = `copilot --allow-all`;
  
  // Apply App Selection Context and Memory
  const projectMemory = getProjectMemoryContext();
  let contextualPrompt = PROMPT_MEMORY_RULE + '\n' + projectMemory + sanitizedPrompt;
  if (selectedApp) {
    const appPath = path.join(APPS_DIR, selectedApp);
    command += ` --add-dir "${appPath}"`;
    contextualPrompt = PROMPT_MEMORY_RULE + '\n' + projectMemory +
      `You are working in the app folder: ${appPath}. Only make amends to files within this folder. Current request: ${sanitizedPrompt}`;
  }

  if (model) {
    command += ` --model "${model}"`;
  }
  if (agent) {
    command += ` --agent "${agent}"`;
  }
  
  const env = { ...process.env };
  if (thoughtLevel) env.COPILOT_REASONING_EFFORT = thoughtLevel.toLowerCase();
  if (model) env.COPILOT_MODEL = model;

  command += ` --log-level all -p "${contextualPrompt}"`;

  const childProcess = exec(command, { env }, (error, stdout, stderr) => {
    delete activeProcesses[sessionId]; // Cleanup
    const response = {
      prompt,
      response: stdout || stderr,
      error: error ? (error.killed ? 'Interrupted by user' : error.message) : null,
      timestamp: new Date().toISOString(),
      model: model || 'default',
      thoughtLevel: thoughtLevel || 'default',
      agent: agent || 'default'
    };
    addActivity(`Prompt finished: ${prompt.substring(0,120)} error=${response.error?response.error:'none'}`);
    if (sessionId) saveToHistory(sessionId, response);
    res.json(response);
  });
});

// stop an active copilot prompt by session id
app.post('/api/stop', (req, res) => {
  const { sessionId } = req.body;
  if (sessionId && activeProcesses[sessionId]) {
    const cp = activeProcesses[sessionId];
    cp.kill('SIGTERM');
    cp.kill('SIGKILL');
    delete activeProcesses[sessionId];
    return res.json({ success: true, message: 'Process stopped' });
  }
  res.json({ success: false, message: 'No active process found' });
});

// History Management
app.get('/api/history', (req, res) => {
  if (!fs.existsSync(HISTORY_DIR)) return res.json([]);
  const files = fs.readdirSync(HISTORY_DIR)
    .filter(f => f.endsWith('.json'))
    .map(f => ({
      id: f.replace('.json', ''),
      name: f.replace('.json', ''),
      date: fs.statSync(path.join(HISTORY_DIR, f)).mtime
    }))
    .sort((a, b) => b.date - a.date);
  res.json(files);
});

app.delete('/api/history/:id', (req, res) => {
  const { id } = req.params;
  const filePath = path.join(HISTORY_DIR, `${id}.json`);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
    return res.json({ success: true });
  }
  res.status(404).json({ error: 'History item not found' });
});

// Rename a history session (change its id/name)
app.post('/api/history/:id/rename', (req, res) => {
  const { id } = req.params;
  const { newId } = req.body || {};

  if (!newId || typeof newId !== 'string') {
    return res.status(400).json({ error: 'newId is required' });
  }

  // sanitize: allow only alphanum, space, dash, underscore, and dots; replace spaces with dashes
  const safeId = newId.trim().replace(/\s+/g, '-').replace(/[^a-zA-Z0-9-_.]/g, '');
  if (!safeId) return res.status(400).json({ error: 'Invalid newId' });

  const oldPath = path.join(HISTORY_DIR, `${id}.json`);
  const newPath = path.join(HISTORY_DIR, `${safeId}.json`);

  if (!fs.existsSync(oldPath)) return res.status(404).json({ error: 'Session not found' });
  if (fs.existsSync(newPath)) return res.status(409).json({ error: 'A session with that name already exists' });

  try {
    fs.renameSync(oldPath, newPath);
    return res.json({ success: true, newId: safeId });
  } catch (err) {
    return res.status(500).json({ error: 'Rename failed', details: err.message });
  }
});

app.get('/api/history/:id', (req, res) => {
  const { id } = req.params;
  const filePath = path.join(HISTORY_DIR, `${id}.json`);
  if (!fs.existsSync(filePath)) return res.json([]);
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    const logs = JSON.parse(content);
    res.json(logs);
  } catch (err) {
    console.error(`Failed to load history for ${id}:`, err);
    res.json([]);
  }
});

// App Management
app.get('/api/apps', (req, res) => {
  res.json(getAppFolders());
});

app.post('/api/apps', (req, res) => {
  const { name } = req.body;
  if (!name) return res.status(400).json({ error: 'App name is required' });
  const normalized = normalizeAppName(name);
  if (!normalized) return res.status(400).json({ error: 'Invalid app name' });
  ensureApp(normalized);
  res.json({ success: true, name: normalized });
});

// delete an app directory
app.delete('/api/apps/:name', (req, res) => {
  const raw = req.params.name;
  const normalized = normalizeAppName(raw);
  if (!normalized) return res.status(400).json({ error: 'Invalid app name' });
  const dir = path.join(APPS_DIR, normalized);
  if (!fs.existsSync(dir)) {
    return res.status(404).json({ error: 'App not found' });
  }
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    res.json({ success: true, name: normalized });
  } catch (err) {
    console.error('Failed to delete app', err);
    res.status(500).json({ error: 'Delete failed' });
  }
});

// rename an existing app folder
app.post('/api/apps/:oldName/rename', (req, res) => {
  const oldName = req.params.oldName;
  const { newName } = req.body || {};
  if (!newName) return res.status(400).json({ error: 'New name required' });

  // locate the real folder even if oldName is un-normalized
  const existing = resolveAppFolderName(oldName);
  if (!existing) {
    return res.status(404).json({ error: 'Original app not found' });
  }

  const normOld = normalizeAppName(existing);
  const normNew = normalizeAppName(newName);
  if (!normNew) return res.status(400).json({ error: 'Invalid new name' });

  const oldPath = path.join(APPS_DIR, existing);
  const newPath = path.join(APPS_DIR, normNew);

  if (normOld === normNew) {
    // names normalize to same slug; but if actual folder name differs (e.g. contains spaces)
    if (existing !== normNew) {
      if (fs.existsSync(newPath)) {
        return res.status(409).json({ error: 'Target name already exists' });
      }
      try {
        fs.renameSync(oldPath, newPath);
      } catch (err) {
        console.error('Failed to rename app', err);
        return res.status(500).json({ error: 'Rename failed' });
      }
    }
    return res.status(200).json({ success: true, newName: normNew });
  }

  if (fs.existsSync(newPath)) {
    return res.status(409).json({ error: 'Target name already exists' });
  }
  try {
    fs.renameSync(oldPath, newPath);
    res.json({ success: true, newName: normNew });
  } catch (err) {
    console.error('Failed to rename app', err);
    res.status(500).json({ error: 'Rename failed' });
  }
});

// Expose Apps via static server for testing
app.use('/test-apps', express.static(APPS_DIR));

// Create a main directory for all apps
app.get('/test-apps', (req, res) => {
  const folders = fs.readdirSync(APPS_DIR, { withFileTypes: true })
    .filter(dirent => dirent.isDirectory())
    .map(dirent => dirent.name);
  
  let html = '<html><body><h1>All Apps</h1><ul>';
  folders.forEach(f => {
    html += `<li><a href="/test-apps/${f}/index.html">${f}</a></li>`;
  });
  html += '</ul></body></html>';
  res.send(html);
});

app.post('/api/history/archive', (req, res) => {
  const { sessionId } = req.body;
  // In this simple implementation, files are already "sessions".
  // Archiving just means we start a new one on the client side.
  res.json({ success: true });
});

app.post('/api/telegram/webhook/set', async (req, res) => {
  try {
    const settings = loadSettings();
    const telegram = settings.notifications?.telegram;
    if (!telegram?.enabled || !telegram.botToken) {
      return res.status(400).json({ success: false, message: 'Telegram is not configured' });
    }

    let webhookUrl = `${PUBLIC_BASE_URL}/telegram/webhook`;
    
    // Telegram webhooks REQUIRE https unless using an IP directly (not recommended).
    // If the URL is http but not localhost, we upgrade it to https automatically.
    if (webhookUrl.startsWith('http://') && !webhookUrl.includes('localhost') && !webhookUrl.includes('127.0.0.1')) {
      webhookUrl = webhookUrl.replace('http://', 'https://');
    }

    const url = `https://api.telegram.org/bot${telegram.botToken}/setWebhook`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: webhookUrl })
    });

    const json = await response.json();
    if (!response.ok || !json.ok) {
      return res.status(400).json({ success: false, message: json.description || 'setWebhook failed' });
    }

    return res.json({ success: true, webhookUrl });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/telegram/webhook', async (req, res) => {
  const update = req.body || {};
  console.log('telegram webhook hit', update);
  const updateId = update.update_id;

  if (hasProcessedTelegramUpdate(updateId)) {
    return res.json({ ok: true, duplicate: true });
  }

  const message = update.message || update.edited_message;
  if (message?.text) {
    markTelegramUpdateProcessed(updateId);
    void handleTelegramInboundMessage(message);
  }

  return res.json({ ok: true });
});

function saveToHistory(sessionId, entry) {
  const filePath = path.join(HISTORY_DIR, `${sessionId}.json`);
  let history = [];
  if (fs.existsSync(filePath)) {
    history = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }
  history.push(entry);
  fs.writeFileSync(filePath, JSON.stringify(history, null, 2));
}

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
