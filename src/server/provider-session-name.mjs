// Native provider metadata only: never submit a prompt or inject terminal keys.
// Claude's documented renameSession operation appends a custom-title entry:
// https://code.claude.com/docs/en/agent-sdk/typescript#renamesession
// Claude Code's own /rename appends an agent-name entry beside it, with the same
// value, and agent-name is the name Claude prints under its prompt and in its
// list of peer sessions. Writing only the first left the deck and Claude naming
// one session two ways, so both go in one write.
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { claudeConfigDir } from './claude-dir.mjs';
import { readCodexSelection } from './codex-selection.mjs';
import { resolveCodexLiveEndpoint, connectCodexLiveRpc } from './codex-live-rpc.mjs';
import { claudeHolderCount } from './claude-holders.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const unavailable = () => { throw Object.assign(new Error('provider_name_not_saved'), { code: 'provider_name_not_saved' }); };
// A running Claude keeps the agent-name it holds in memory and appends it again
// over any other, on its next metadata write and as it exits; it reads back an
// outside custom-title, never an outside agent-name. Renamed under it, its
// conversation would carry two names that take turns. So a session Claude
// runs is not written to here: its name waits for the session's next prompt,
// which renames it in Claude itself (claude-pending-name.mjs).
const running = () => { throw Object.assign(new Error('provider_session_live'), { code: 'provider_session_live' }); };

export async function renameProviderSession(provider, sessionId, name, options = {}) {
  if (!uuid.test(sessionId) || typeof name !== 'string' || !name.trim()) return unavailable();
  if (provider === 'codex') {
    const selection = await (options.readSelection ?? readCodexSelection)(options);
    const endpoint = await (options.resolveEndpoint ?? resolveCodexLiveEndpoint)(selection.originalHome, options);
    const rpc = await (options.connectRpc ?? connectCodexLiveRpc)(endpoint);
    try {
      const { thread } = await rpc.request('thread/read', { threadId: sessionId, includeTurns: false });
      if (thread?.id !== sessionId) return unavailable();
      await rpc.request('thread/name/set', { threadId: sessionId, name });
      return;
    } finally { rpc.close(); }
  }
  if (provider !== 'claude') return unavailable();
  const configDir = claudeConfigDir(options.env, options.home);
  if (await (options.holders ?? claudeHolderCount)(sessionId, { claudeDir: configDir }) > 0) return running();
  const root = await realpath(join(configDir, 'projects'));
  const matches = [];
  // Only immediate project directories; never follow a transcript or project symlink.
  const dirs = await readdir(root, { withFileTypes: true });
  if (dirs.length > 10_000) return unavailable();
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    const parent = join(root, dir.name), path = join(parent, `${sessionId}.jsonl`);
    try {
      if (await realpath(parent) !== parent) continue;
      const info = await lstat(path);
      if (!info.isFile() || info.nlink !== 1) continue;
      matches.push({ path, info });
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  if (matches.length !== 1) return unavailable();
  const { path, info } = matches[0];
  const file = await open(path, constants.O_RDWR | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0));
  try {
    const current = await file.stat();
    if (!current.isFile() || current.dev !== info.dev || current.ino !== info.ino || current.nlink !== 1
      || typeof process.getuid === 'function' && current.uid !== process.getuid()) return unavailable();
    if (current.size > 0) {
      const last = Buffer.alloc(1);
      await file.read(last, 0, 1, current.size - 1);
      if (last[0] !== 10) return unavailable(); // Do not splice into an in-flight JSONL write.
    }
    await file.write(claudeNameRecords(sessionId, name));
    await file.sync();
  } finally { await file.close(); }
}

function claudeNameRecords(sessionId, name) {
  return [
    { type: 'custom-title', customTitle: name, sessionId },
    { type: 'agent-name', agentName: name, sessionId },
  ].map(record => JSON.stringify(record) + '\n').join('');
}
