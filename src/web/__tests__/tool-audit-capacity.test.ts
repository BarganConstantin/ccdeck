// A journal too big for the report worker must be answered, not crash. The worker holds the
// whole journal in memory and used to run out of it (ERR_WORKER_OUT_OF_MEMORY) at about a
// quarter of a million calls, before its own cap could say so; every open of the Tool
// activity, Skills and Time views then answered 500.
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, stat, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { rmTempDir } from './rm-temp-dir';
// @ts-expect-error server module
import { createToolAudit, isCapacityError, CAPACITY_MESSAGE } from '../../server/tool-audit.mjs';
// @ts-expect-error server module
import { buildToolAuditReport } from '../../server/tool-audit-report.mjs';
// @ts-expect-error server module
import { buildSkillReport } from '../../server/tool-audit-skills.mjs';

const dirs: string[] = [];
afterEach(async () => { for (const d of dirs.splice(0)) await rmTempDir(d); });

const NOW = Date.parse('2026-10-13T10:00:00Z');
const meta = { startedAt: NOW - 86400000, retentionDays: 90, deviceId: 'd', skillsSince: NOW - 86400000, turnsSince: NOW - 86400000 };
const query = { provider: 'all', days: 90, view: 'tools' };

async function journal(calls: number, kind: 'start' | 'skill') {
  const dir = await mkdtemp(join(tmpdir(), 'ccdeck-audit-cap-')); dirs.push(dir);
  const lines: string[] = [];
  for (let i = 0; i < calls; i++) {
    const id = createHash('sha256').update(String(i)).digest('hex');
    lines.push(JSON.stringify(kind === 'start'
      ? { id, provider: 'claude', kind, t: NOW, at: NOW, clock: 'hook', tool: 'Read', operations: ['Read'] }
      : { id, provider: 'claude', kind, t: NOW, at: NOW, clock: 'hook', skill: 's', origin: 'typed', session: 'x', project: null, subagent: false, repeat: false }));
  }
  const path = join(dir, '2026-10-13.jsonl');
  await writeFile(path, lines.join('\n') + '\n');
  return [{ path, size: (await stat(path)).size }];
}
const io = { createReadStream, createInterface };

describe('report capacity', () => {
  it('reads a journal just under the cap', async () => {
    const report = await buildToolAuditReport({ files: await journal(1000, 'start'), query, now: NOW, meta }, io);
    expect(report.ok).toBe(true);
  });
  it('the tool report refuses past 150 thousand calls with the capacity words', async () => {
    const files = await journal(150_001, 'start');
    await expect(buildToolAuditReport({ files, query, now: NOW, meta }, io)).rejects.toThrow(/exceeds report capacity; choose shorter retention/);
  }, 60_000);
  it('the skills report has the same cap', async () => {
    const files = await journal(150_001, 'skill');
    await expect(buildSkillReport({ files, query: { ...query, view: 'skills' }, now: NOW, meta }, io)).rejects.toThrow(/exceeds report capacity/);
  }, 60_000);
});

describe('a report that cannot be read', () => {
  const make = async (runReport: () => Promise<unknown>) => {
    const dir = await mkdtemp(join(tmpdir(), 'ccdeck-audit-cap-')); dirs.push(dir);
    const audit = createToolAudit({ dir, runReport }); await audit.start(); return audit;
  };
  it('answers too_large (a 409), not an error, when the worker ran out of memory', async () => {
    const audit = await make(() => Promise.reject(Object.assign(new Error('Worker terminated due to reaching memory limit: JS heap out of memory'), { code: 'ERR_WORKER_OUT_OF_MEMORY' })));
    const report = await audit.report({ provider: 'all', days: 90, view: 'tools' }, new AbortController().signal);
    expect(report).toEqual({ ok: false, reason: 'too_large', message: expect.stringMatching(/exceeds report capacity/) });
    await audit.close();
  });
  it('answers too_large when the worker\'s own cap tripped', async () => {
    const audit = await make(() => Promise.reject(new Error(CAPACITY_MESSAGE)));
    expect(await audit.report({ provider: 'all', days: 90, view: 'tools' }, new AbortController().signal)).toMatchObject({ ok: false, reason: 'too_large' });
    await audit.close();
  });
  it('still throws for an error that is not about size', async () => {
    const audit = await make(() => Promise.reject(new Error('Report timed out')));
    await expect(audit.report({ provider: 'all', days: 90, view: 'tools' }, new AbortController().signal)).rejects.toThrow('Report timed out');
    await audit.close();
  });
  it('knows a capacity error by code or by words', () => {
    expect(isCapacityError({ code: 'ERR_WORKER_OUT_OF_MEMORY' })).toBe(true);
    expect(isCapacityError(new Error('Daily history exceeds report capacity'))).toBe(true);
    expect(isCapacityError(new Error('Report timed out'))).toBe(false);
  });
});
