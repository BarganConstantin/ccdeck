import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { rmTempDir } from './rm-temp-dir';
// @ts-expect-error server module
import { createToolAudit } from '../../server/tool-audit.mjs';
// @ts-expect-error server module
import { auditQuery } from '../../server/tool-audit-routes.mjs';
// @ts-expect-error server module
import { codexSkillState, codexSkillUses, noteCodexSkills, parseSkillCatalog } from '../../server/codex-skills.mjs';
import { countingStartedLate, dayOriginParts, dayOrigins, findSkillHighlights, originLine, originShares, skillParts, skillSummary, sortSkills, typedCommandsNote, useOrigin } from '../skill-activity';
import type { SkillRow } from '../tool-audit';

const dirs: string[] = []; const audits: any[] = [];
const START = Date.parse('2026-10-13T10:00:00Z');
let clock = START;
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'ccdeck-skill-activity-')); dirs.push(dir);
  const audit = createToolAudit({ dir, now: () => clock }); audits.push(audit); await audit.start(); return { audit, dir };
}
afterEach(async () => { for (const a of audits.splice(0)) await a.close(); for (const d of dirs.splice(0)) await rmTempDir(d); clock = START; });

const skillCall = (id: string, skill: string, extra = {}) => ({ session_id: 'session1', cwd: '/home/me/work/billing', tool_use_id: id,
  hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill, args: 'private brief' }, ...extra });
const ended = (id: string, failed = false) => ({ session_id: 'session1', tool_use_id: id, hook_event_name: failed ? 'PostToolUseFailure' : 'PostToolUse', tool_name: 'Skill' });
const typed = (name: string, args = '', extra = {}) => ({ session_id: 'session1', cwd: '/home/me/work/billing', hook_event_name: 'UserPromptExpansion',
  expansion_type: 'slash_command', command_name: name, command_args: args, command_source: 'userSettings', prompt: `/${name} ${args}`, ...extra });
const skills = (audit: any, extra = {}) => audit.report({ view: 'skills', provider: 'all', days: 90, ...extra });

describe('Skill activity collection', () => {
  it('counts a Skill call by name, keeps its outcome, and leaves the Tools report as it was', async () => {
    const { audit } = await setup();
    audit.observe(skillCall('a', 'matt-pr'), 'hook'); audit.observe(ended('a'), 'hook');
    audit.observe(skillCall('b', 'matt-pr'), 'hook'); audit.observe(ended('b', true), 'hook');
    audit.observe(skillCall('c', '/impeccable'), 'hook');
    audit.observe(typed('impeccable', 'polish'), 'hook', { receivedAt: clock });
    const r = await skills(audit);
    expect(r.rows.map((row: any) => [row.name, row.uses, row.failed])).toEqual([['impeccable', 2, 0], ['matt-pr', 2, 1]]);
    expect(r.total).toBe(4); expect(r.failed).toBe(1); expect(r.corrupt).toBe(0);
    const impeccable = r.rows.find((row: any) => row.name === 'impeccable');
    expect([impeccable.typed, impeccable.agent, impeccable.detected]).toEqual([1, 1, 0]);
    const tools = await audit.report({ provider: 'all', days: 90 });
    expect(tools.rows.map((row: any) => [row.operation, row.calls])).toEqual([['Skill', 3]]);
    expect(tools.corrupt).toBe(0); expect(tools.orphaned).toBe(0);
  });
  it('keeps the skill, session and project folder, never arguments or paths', async () => {
    const { audit, dir } = await setup();
    audit.observe(skillCall('a', 'matt-pr'), 'hook'); audit.observe(typed('loop', 'private brief'), 'hook');
    await audit.status();
    const data = (await Promise.all((await readdir(dir)).filter(f => f.endsWith('.jsonl')).map(f => readFile(join(dir, f), 'utf8')))).join('');
    expect(data).toContain('"skill":"matt-pr"'); expect(data).toContain('"session":"session1"'); expect(data).toContain('"project":"billing"');
    expect(data).not.toContain('private brief'); expect(data).not.toContain('/home/me'); expect(data).not.toContain('userSettings');
  });
  it('counts the same command run again with the same arguments as a repeat, not a use', async () => {
    const { audit } = await setup();
    audit.observe(typed('loop', 'check CI'), 'hook', { receivedAt: clock });
    for (let i = 1; i <= 3; i++) { clock += 60000; audit.observe(typed('loop', 'check CI', { prompt_id: `p${i}` }), 'hook', { receivedAt: clock }); }
    clock += 60000; audit.observe(typed('loop', 'something else', { prompt_id: 'p9' }), 'hook', { receivedAt: clock });
    audit.observe(typed('loop', 'check CI', { session_id: 'session2', prompt_id: 'p10' }), 'hook', { receivedAt: clock });
    const r = await skills(audit, { skill: 'loop' });
    expect(r.rows[0]).toMatchObject({ name: 'loop', uses: 3, repeats: 3, sessions: 2 });
    expect(r.repeats).toBe(3); expect(r.details.total).toBe(3); expect(r.details.recent).toHaveLength(3);
  });
  it('ignores MCP prompts, replays, other sources and names that are not a skill', async () => {
    const { audit } = await setup();
    audit.observe(typed('mcp__github__review', '', { expansion_type: 'mcp_prompt' }), 'hook');
    audit.observe(typed('loop'), 'hook', { replay: true });
    audit.observe(typed('loop'), 'peer');
    audit.observe(typed('two words'), 'hook');
    audit.observe(skillCall('x', '<script>'), 'hook');
    audit.observe(skillCall('y', 'loop', { provider: 'codex' }), 'codex');
    expect((await skills(audit)).total).toBe(0);
  });
  it('attributes a subagent’s skill to its session and marks it', async () => {
    const { audit } = await setup();
    audit.observe(skillCall('a', 'dataviz', { agent_id: 'agent-7' }), 'hook');
    const r = await skills(audit, { skill: 'dataviz' });
    expect(r.rows[0]).toMatchObject({ uses: 1, agent: 1, subagent: 1 });
    expect(r.details.recent[0]).toMatchObject({ session: 'session1', project: 'billing', subagent: true, origin: 'agent', provider: 'claude' });
  });
  it('merges one name across agents, filters by agent and period, and lands a forked Codex copy on the same row', async () => {
    const { audit } = await setup();
    audit.observe(skillCall('a', 'impeccable'), 'hook', { receivedAt: clock });
    audit.observeSkill({ key: 'turn1|impeccable', name: 'impeccable', origin: 'detected', session: 'codex1', cwd: '/home/me/site', subagent: false, at: clock });
    audit.observeSkill({ key: 'turn1|impeccable', name: 'impeccable', origin: 'detected', session: 'fork1', cwd: '/home/me/site', subagent: true, at: clock });
    audit.observeSkill({ key: 'turn2|impeccable', name: 'impeccable', origin: 'typed', session: 'codex1', cwd: '/home/me/site', subagent: false, at: clock - 3 * 86400000 });
    const all = await skills(audit);
    expect(all.rows[0]).toMatchObject({ name: 'impeccable', uses: 3, providers: { claude: 1, codex: 2 }, typed: 1, detected: 1, agent: 1 });
    expect(all.duplicates).toBe(1);
    expect((await skills(audit, { provider: 'codex' })).total).toBe(2);
    expect((await skills(audit, { provider: 'claude', days: 1 })).total).toBe(1);
    expect((await skills(audit, { provider: 'codex', days: 1 })).total).toBe(1);
  });
  it('details a skill: its projects, latest uses and days before counting began', async () => {
    const { audit } = await setup();
    for (const [i, cwd] of ['/w/billing', '/w/billing', '/w/site'].entries()) audit.observe(skillCall(`c${i}`, 'matt-pr', { cwd }), 'hook', { receivedAt: clock - 3 + i });
    const r = await skills(audit, { skill: 'matt-pr', history: true, timeZone: 'UTC', days: 7 });
    expect(r.details.projects).toEqual([{ name: 'billing', uses: 2 }, { name: 'site', uses: 1 }]);
    expect(r.details.recent.map((use: any) => use.project)).toEqual(['site', 'billing', 'billing']);
    const days = r.details.history.days;
    expect(days.at(-1)).toMatchObject({ date: '2026-10-13', uses: 3, status: 'used' });
    expect(days[0].status).toBe('outside-history');
    expect(r.countedSince).toBe(START);
  });
  it('splits a skill’s days by who started it, and says what its five named projects leave out', async () => {
    const { audit } = await setup();
    for (const [i, cwd] of ['/w/a', '/w/a', '/w/b', '/w/c', '/w/d', '/w/e', '/w/f', '/w/g', '/w/g'].entries()) audit.observe(skillCall(`c${i}`, 'matt-pr', { cwd }), 'hook', { receivedAt: clock - 20 + i });
    audit.observe(typed('matt-pr', 'brief', { cwd: undefined }), 'hook', { receivedAt: clock - 5 });
    audit.observeSkill({ key: 'turn1|matt-pr', name: 'matt-pr', origin: 'detected', session: 'codex1', cwd: '/w/a', subagent: false, at: clock - 1 });
    const { details } = await skills(audit, { skill: 'matt-pr', history: true, timeZone: 'UTC', days: 7 });
    expect(details.projects).toEqual([{ name: 'a', uses: 3 }, { name: 'g', uses: 2 }, { name: 'b', uses: 1 }, { name: 'c', uses: 1 }, { name: 'd', uses: 1 }]);
    // The named five, the rest and the uses with no folder add up to every use.
    expect(details.moreProjects).toEqual({ projects: 2, uses: 2 });
    expect(details.projectless).toBe(1);
    expect(details.total).toBe(11);
    expect(details.history.days.at(-1)).toMatchObject({ date: '2026-10-13', uses: 11, agent: 9, typed: 1, detected: 1 });
    expect(details.history.days[0]).toMatchObject({ uses: 0, agent: 0, typed: 0, detected: 0 });
  });
  it('starts counting skills when an older journal first meets this build, and again after Clear', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ccdeck-skill-activity-')); dirs.push(dir);
    await writeFile(join(dir, 'settings.json'), JSON.stringify({ v: 1, deviceId: '11111111-1111-4111-8111-111111111111', epoch: '22222222-2222-4222-8222-222222222222', retentionDays: 90, startedAt: START - 86400000 }));
    const audit = createToolAudit({ dir, now: () => clock }); audits.push(audit); await audit.start();
    expect((await skills(audit)).countedSince).toBe(START);
    clock += 1000; await audit.clear();
    expect((await skills(audit)).countedSince).toBe(START + 1000);
  });
});

describe('Skill activity query', () => {
  it('takes a skill only with the skills view, and history needs one', () => {
    expect(auditQuery(new URLSearchParams('view=skills&skill=anthropic-skills:docx&history=1&timeZone=UTC'))).toMatchObject({ view: 'skills', skill: 'anthropic-skills:docx', history: true });
    expect(auditQuery(new URLSearchParams('view=skills'))).toMatchObject({ view: 'skills', provider: 'all', days: 7 });
    for (const q of ['view=skills&operation=Read', 'skill=loop', 'view=skills&history=1', 'view=other', 'view=skills&skill=two%20words', `view=skills&skill=${'x'.repeat(151)}`]) {
      expect(auditQuery(new URLSearchParams(q)), q).toBeNull();
    }
    expect(auditQuery(new URLSearchParams('operation=Read'))).toMatchObject({ operation: 'Read' });
  });
});

const catalog = [
  '<skills_instructions>', '## Skills', '### Skill roots',
  '- `r0` = `/home/me/.agents/skills`', '- `r1` = `/home/me/.codex/plugins/cache/openai-bundled`',
  '### Available skills',
  '- impeccable: Design work (polish, audit). (file: r0/impeccable/SKILL.md)',
  '- visualize:visualize: Charts: anything. (file: r1/visualize/1.0.39/skills/visualize/SKILL.md)',
  '</skills_instructions>',
].join('\n');
const developer = { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: catalog }] } };
const turn = (id: string) => ({ type: 'event_msg', timestamp: '2026-10-13T10:00:00.000Z', payload: { type: 'task_started', turn_id: id } });
const injected = (name: string) => ({ type: 'response_item', timestamp: '2026-10-13T10:00:01.000Z', payload: { type: 'message', role: 'user',
  content: [{ type: 'input_text', text: `<skill>\n<name>${name}</name>\n<path>/home/me/.agents/skills/${name}/SKILL.md</path>\nbody\n</skill>` }] } });
const command = (turnId: string, parsed: unknown[], exit = 0) => ({ type: 'event_msg', timestamp: '2026-10-13T10:00:02.000Z', payload: { type: 'item_completed', turn_id: turnId,
  item: { type: 'CommandExecution', command: ['/bin/bash', '-lc', 'x'], cwd: 'file:///home/me/.agents/skills/impeccable', parsed_cmd: parsed, exit_code: exit } } });
const read = (path: string) => ({ type: 'read', cmd: `cat ${path}`, name: 'SKILL.md', path });

describe('Codex skill detection', () => {
  it('reads a catalog: roots, names with a namespace, and descriptions with brackets', () => {
    const parsed = parseSkillCatalog(catalog);
    expect([...parsed.files]).toEqual([['/home/me/.agents/skills/impeccable/SKILL.md', 'impeccable'], ['/home/me/.codex/plugins/cache/openai-bundled/visualize/1.0.39/skills/visualize/SKILL.md', 'visualize:visualize']]);
    expect(parseSkillCatalog('no catalog here')).toBeNull();
  });
  it('counts an injected skill and a read or script run of a catalog skill, once per turn and skill', () => {
    const skills = codexSkillState(); const uses = (obj: unknown) => codexSkillUses(obj, skills);
    expect(uses(developer)).toEqual([]); expect(uses(turn('t1'))).toEqual([]);
    expect(uses(injected('impeccable'))).toMatchObject([{ key: 't1|impeccable', name: 'impeccable', origin: 'typed' }]);
    expect(uses(command('t1', [read('/home/me/.agents/skills/impeccable/SKILL.md')]))).toEqual([]);
    expect(uses(command('t1', [read('SKILL.md')]))).toEqual([]);
    expect(uses(turn('t2'))).toEqual([]);
    expect(uses(command('t2', [read('SKILL.md')]))).toMatchObject([{ key: 't2|impeccable', origin: 'detected' }]);
    expect(uses(command('t3', [{ type: 'unknown', cmd: 'python3 /home/me/.codex/plugins/cache/openai-bundled/visualize/1.0.39/skills/visualize/scripts/chart.py' }])))
      .toMatchObject([{ key: 't3|visualize:visualize', name: 'visualize:visualize', origin: 'detected' }]);
  });
  it('reads a rollout by its own path rules, not the host’s: Windows paths on Linux, and POSIX ones on Windows', () => {
    const windows = catalog.replace('`/home/me/.agents/skills`', '`C:\\Users\\me\\.agents\\skills`');
    const skills = codexSkillState(); const uses = (obj: unknown) => codexSkillUses(obj, skills);
    uses({ ...developer, payload: { ...developer.payload, content: [{ type: 'input_text', text: windows }] } });
    const at = (turnId: string, cwd: string, parsed: unknown[]) => { const line = command(turnId, parsed); line.payload.item.cwd = cwd; return line; };
    expect(uses(at('t1', 'file:///C:/Users/me/.agents/skills/impeccable', [read('SKILL.md')]))).toMatchObject([{ key: 't1|impeccable', origin: 'detected' }]);
    expect(uses(at('t2', 'C:\\Users\\me\\work', [read('..\\.agents\\skills\\impeccable\\SKILL.md')]))).toMatchObject([{ key: 't2|impeccable' }]);
    expect(uses(at('t3', 'C:\\Users\\me\\work', [read('D:\\Users\\me\\.agents\\skills\\impeccable\\SKILL.md')]))).toEqual([]);
    expect(uses(at('t3', 'C:\\Users\\me\\work', [read('C:\\Users\\me\\.agents\\skills\\impeccable\\SKILL.md')]))).toMatchObject([{ key: 't3|impeccable' }]);
  });
  it('does not count failed reads, searches, or a SKILL.md outside the catalog', () => {
    const skills = codexSkillState(); const uses = (obj: unknown) => codexSkillUses(obj, skills);
    uses(developer);
    expect(uses(command('t1', [read('/home/me/.agents/skills/impeccable/SKILL.md')], 1))).toEqual([]);
    expect(uses(command('t1', [{ type: 'search', cmd: 'rg -g SKILL.md impeccable', query: 'impeccable' }]))).toEqual([]);
    expect(uses(command('t1', [read('/home/me/.claude/skills/impeccable/SKILL.md')]))).toEqual([]);
    expect(uses(command('t1', [{ type: 'list_files', cmd: 'ls /home/me/.agents/skills/impeccable/scripts/' }]))).toEqual([]);
  });
  it('reads the catalog off the rollout’s head for a session it joined late', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ccdeck-skill-activity-')); dirs.push(dir);
    const path = join(dir, 'rollout.jsonl');
    await writeFile(path, [{ type: 'session_meta', payload: { id: 'codex1' } }, developer].map(line => JSON.stringify(line)).join('\n') + '\n');
    const noted: any[] = [];
    const state = { sid: 'codex1', cwd: '/home/me/site', link: { parent_session_id: 'parent1' }, path };
    noteCodexSkills(command('t1', [read('/home/me/.agents/skills/impeccable/SKILL.md')]), state, (use: unknown) => noted.push(use));
    expect(noted).toEqual([]);
    // The catalog is read from disk in the background; a slow runner can take longer than a fixed sleep.
    await vi.waitFor(() => expect(noted).toMatchObject([{ key: 't1|impeccable', name: 'impeccable', origin: 'detected', session: 'parent1', subagent: true, cwd: '/home/me/site' }]), { timeout: 5000, interval: 20 });
  });
});

describe('Skill activity list', () => {
  const row = (name: string, uses: number, lastAt: number, extra: Partial<SkillRow> = {}): SkillRow => ({ name, uses, lastAt, repeats: 0, failed: 0, typed: 0,
    agent: uses, detected: 0, subagent: 0, providers: { claude: uses, codex: 0 }, firstAt: 0, sessions: 1, projects: 1, ...extra });
  const rows = [row('loop', 3, 50), row('anthropic-skills:docx', 9, 10), row('impeccable', 3, 90)];
  it('ranks by uses, then by latest, and sorts names by what comes after the namespace', () => {
    expect(sortSkills(rows, 'uses').map(r => r.name)).toEqual(['anthropic-skills:docx', 'impeccable', 'loop']);
    expect(sortSkills(rows, 'recent').map(r => r.name)).toEqual(['impeccable', 'loop', 'anthropic-skills:docx']);
    expect(sortSkills(rows, 'name').map(r => r.name)).toEqual(['anthropic-skills:docx', 'impeccable', 'loop']);
    expect(sortSkills(rows, 'uses', ' DOCX ').map(r => r.name)).toEqual(['anthropic-skills:docx']);
  });
  it('quiets a plugin’s namespace and leaves a plain name whole', () => {
    expect(skillParts('anthropic-skills:docx')).toEqual({ namespace: 'anthropic-skills:', short: 'docx' });
    expect(skillParts('matt-pr')).toEqual({ namespace: '', short: 'matt-pr' });
    expect(skillParts('odd:')).toEqual({ namespace: '', short: 'odd:' });
  });
  it('says under a skill who started it, with counts only once more than one did', () => {
    expect(originLine(row('x', 6, 0, { typed: 2, agent: 3, detected: 1, providers: { claude: 5, codex: 1 } }))).toBe('Picked by Claude 3, Codex 1 · typed by you 2');
    expect(originLine(row('x', 1, 0))).toBe('Picked by Claude');
    expect(originLine(row('x', 2, 0, { agent: 0, typed: 2 }))).toBe('Typed by you');
    expect(originLine(row('x', 2, 0, { agent: 0, typed: 2, providers: { claude: 0, codex: 2 } }))).toBe('Typed by you in Codex');
    expect(originLine(row('x', 2, 0, { agent: 0, detected: 2, providers: { claude: 0, codex: 2 } }))).toBe('Picked by Codex');
  });
  it('names who started one use, and a day’s uses by who started them in the ring’s order', () => {
    expect(useOrigin({ origin: 'agent', provider: 'claude' })).toBe('Picked by Claude');
    expect(useOrigin({ origin: 'detected', provider: 'codex' })).toBe('Picked by Codex');
    expect(useOrigin({ origin: 'typed', provider: 'claude' })).toBe('Typed by you');
    expect(useOrigin({ origin: 'typed', provider: 'codex' })).toBe('Typed in Codex');
    expect(dayOrigins({ typed: 1, agent: 3, detected: 0 })).toBe('3 picked by Claude, 1 typed by you');
    expect(dayOriginParts({ typed: 2, agent: 0, detected: 1 })).toEqual([{ id: 'detected', text: '1 picked by Codex' }, { id: 'typed', text: '2 typed by you' }]);
    expect(dayOrigins({ typed: 0, agent: 0, detected: 0 })).toBe('');
  });
  it('splits the period’s uses by who started them, naming the skill each way mostly was', () => {
    const report = { typedCommands: 'on' as const, rows: [row('impeccable', 8, 9, { agent: 6, typed: 2 }), row('loop', 3, 5, { agent: 0, typed: 3 }),
      row('docs', 1, 1, { agent: 0, detected: 1 }), row('idle', 0, 0, { agent: 0, repeats: 4 })] };
    expect(originShares(report, 'all')).toEqual([
      { id: 'agent', label: 'Picked by Claude', uses: 6, share: '50%', fact: 'Only impeccable' },
      { id: 'detected', label: 'Picked by Codex', uses: 1, share: '8%', fact: 'Only docs' },
      { id: 'typed', label: 'Typed by you', uses: 5, share: '42%', fact: 'Mostly loop' },
    ]);
    // Claude's slash commands not reaching the deck reads as uncounted, never as "you never type one".
    const claudeOnly = { typedCommands: 'skipped' as const, rows: [row('impeccable', 4, 9)] };
    expect(originShares(claudeOnly, 'claude').map(part => [part.id, part.uses, part.fact])).toEqual([['agent', 4, 'Only impeccable'], ['typed', 0, 'Slash commands are not counted']]);
    expect(originShares(claudeOnly, 'codex').map(part => part.id)).toEqual(['agent']);
    expect(originShares({ rows: [row('idle', 0, 0, { agent: 0, repeats: 2 })] }, 'all')).toEqual([]);
  });
  it('sums the period in one sentence and leaves repeats out of the count', () => {
    const summary = skillSummary({ total: 1, failed: 0, repeats: 4, rows: [row('loop', 1, 0, { repeats: 4 }), row('idle', 0, 0, { repeats: 2 })] }, 'claude', '7');
    expect(summary).toEqual({ period: '7 days', who: 'Claude', skills: '1 skill', uses: 'once', failed: 0, repeats: 4 });
    expect(countingStartedLate({ countedSince: 10, since: 5 })).toBe(true);
    expect(countingStartedLate({ countedSince: 5, since: 10 })).toBe(false);
  });
  it('says why typed commands are not counted, only when they are not and only for Claude', () => {
    expect(typedCommandsNote({ typedCommands: 'on' }, 'all')).toBeNull();
    expect(typedCommandsNote({}, 'all')).toBeNull();
    expect(typedCommandsNote({ typedCommands: 'skipped' }, 'codex')).toBeNull();
    expect(typedCommandsNote({ typedCommands: 'skipped' }, 'claude')).toMatch(/not counted yet: that needs Claude Code 2\.1\.116 or newer/);
    expect(typedCommandsNote({ typedCommands: 'off' }, 'all')).toMatch(/AGENTS_DECK_SKILL_HOOK turned off/);
  });
  it('picks at most three things worth a look, one per skill: failing, the go-to, the one always typed, then quiet and new', () => {
    const DAY = 86400000, until = Date.parse('2026-10-24T12:00:00Z'), since = until - 30 * DAY;
    const go = row('impeccable', 8, until - DAY, { sessions: 7, firstAt: until - 20 * DAY });
    const typedOnly = row('loop', 4, until - DAY, { agent: 0, typed: 4, firstAt: until - 25 * DAY });
    const quiet = row('grill', 3, until - 10 * DAY, { firstAt: until - 28 * DAY });
    const fresh = row('dataviz', 1, until - DAY, { firstAt: until - DAY });
    const failing = row('broken', 2, until - 2 * DAY, { failed: 2, firstAt: until - 15 * DAY });
    const report = (rows: SkillRow[], extra = {}) => ({ rows, total: rows.reduce((sum, r) => sum + r.uses, 0), since, until, countedSince: since, typedCommands: 'on' as const, ...extra });
    const kinds = (r: ReturnType<typeof report>, provider: 'all' | 'claude' = 'all') => findSkillHighlights(r, provider).map(h => [h.kind, h.skill]);

    expect(kinds(report([go, typedOnly, quiet, fresh, failing]))).toEqual([['failing', 'broken'], ['top', 'impeccable'], ['typed', 'loop']]);
    expect(kinds(report([go, typedOnly, quiet, fresh]))).toEqual([['top', 'impeccable'], ['typed', 'loop'], ['quiet', 'grill']]);
    expect(findSkillHighlights(report([go, typedOnly, quiet]), 'all').map(h => h.detail)).toEqual([
      '8 of 15 uses (53%), in 7 sessions.',
      'Typed 4 times, never picked by Claude on its own. If it should be, its description needs the words you use.',
      `3 uses, none since ${new Date(until - 10 * DAY).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}.`,
    ]);
    // Typed commands that never reach the deck cannot say a skill is always typed.
    expect(kinds(report([go, typedOnly, quiet, fresh], { typedCommands: 'skipped' }), 'claude')).toEqual([['top', 'impeccable'], ['quiet', 'grill'], ['new', 'dataviz']]);
    // Ten days watched say nothing about quiet or new; one skill is nobody's go-to.
    expect(kinds(report([go, quiet, fresh], { countedSince: until - 10 * DAY }))).toEqual([['top', 'impeccable']]);
    expect(kinds(report([go]))).toEqual([]);
  });
});
