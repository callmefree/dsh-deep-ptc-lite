import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { programPauseIssue, shellPauseSeconds } from '../lib/sleep-lint.mjs';
import { reachabilityGuard } from '../lib/rules.mjs';
import { finishPromoted, steerableJobs, steerableQuestions, steerableTool, steeringWatch } from '../lib/reachable.mjs';
import { createApprovalJobs, isEscalation } from '../lib/approval-jobs.mjs';

const config = { foregroundSeconds: 30, maxQuestionSeconds: 300, maxPollsPerProgram: 3 };

function fakeHost() {
  const events = new EventEmitter();
  return {
    ctx: { on: (name, listener) => { events.on(name, listener); return () => events.off(name, listener); } },
    steer(agent, text = 'stop and read this') {
      const message = { id: `m${Math.random()}`, source: { kind: 'user' }, content: text };
      agent.inbox.nextStep.push(message);
      events.emit('agent/inbox/inserted', { agent, message });
    },
  };
}

test('sleep-lint detects foreground sleeps and run_code timer awaits', () => {
  assert.equal(shellPauseSeconds('npm test'), 0);
  assert.equal(shellPauseSeconds('sleep 60'), 60);
  assert.equal(shellPauseSeconds('sleep 60 &'), 0);
  assert.equal(shellPauseSeconds('echo "sleep 60"'), 0);
  assert.match(programPauseIssue('await new Promise(r => setTimeout(r, 60000))'), /60000 ms/);
  assert.equal(programPauseIssue('await new Promise(r => setTimeout(r, 1000))'), undefined);
  assert.match(programPauseIssue('import time\ntime.sleep(15)', 'python'), /15 s/);
});

test('reachabilityGuard blocks sleeps, poll loops, and invalid question timeouts', () => {
  const agent = { id: 'a1', inbox: { nextStep: [] } };
  const running = { id: 'job-1', status: 'running' };
  const guard = reachabilityGuard(config, () => ({ list: () => [running] }));

  assert.match(guard({ name: 'bash', arguments: { command: 'sleep 20' } }), /refuses/);
  assert.equal(guard({ name: 'bash', arguments: { command: 'sleep 20', run_in_background: true } }), undefined);

  for (let i = 0; i < 3; i++) {
    assert.equal(guard({ name: 'job_output', agent, rootCallId: 'r1', callId: `c${i}`, arguments: { job_id: 'job-1' } }), undefined);
  }
  assert.match(guard({ name: 'job_output', agent, rootCallId: 'r1', callId: 'c4', arguments: { job_id: 'job-1' } }), /polling job/);

  assert.match(guard({ name: 'ask_user_question', arguments: { timeout: 0 } }), /0 < timeout/);
  assert.equal(guard({ name: 'ask_user_question', arguments: { timeout: 120 } }), undefined);

  agent.inbox.nextStep.push({ source: { kind: 'user' } });
  assert.match(guard({ name: 'job_output', agent, arguments: { job_id: 'job-1', wait: true } }), /new message/);
});

test('steerableJobs yields early when user sends a steering message', async () => {
  const host = fakeHost();
  const watch = steeringWatch(host.ctx);
  const agent = { id: 'a1', inbox: { nextStep: [] } };
  const baseJobs = {
    async wait(id, timeoutMs, _owner, signal) {
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, timeoutMs);
        signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); }, { once: true });
      });
      return { id, status: 'running' };
    },
  };
  const jobs = steerableJobs(baseJobs, watch);
  const wrapped = steerableTool({
    name: 'bash',
    execute: async (_args, exec) => {
      const res = await jobs.wait('j1', 10000, exec.agent.id, exec.signal);
      return res.status === 'running'
        ? { kind: 'promoted', jobId: 'j1', timeoutMs: 10000 }
        : { kind: 'foreground' };
    },
  }, finishPromoted);

  const ac = new AbortController();
  const promise = wrapped.execute({}, { agent, signal: ac.signal });
  setTimeout(() => host.steer(agent), 20);
  const res = await promise;
  assert.equal(res.kind, 'promoted');
  assert.ok(res.timeoutMs < 5000);
});

test('steerableQuestions expires timed question when user writes', async () => {
  const host = fakeHost();
  const watch = steeringWatch(host.ctx);
  const agent = { id: 'a1', inbox: { nextStep: [] } };
  let closed = false;
  const baseQuestions = {
    waits: new Map([[agent, new Map([['call-1', { timeout: 'timed-out', close: () => { closed = true; } }]])]]),
    askTimed: () => new Promise(resolve => setTimeout(() => resolve({ timedOut: true }), 100)),
  };
  const wrapped = steerableQuestions(baseQuestions, watch);
  const p = wrapped.askTimed({ agent }, 'call-1', 5000);
  host.steer(agent);
  await p;
  assert.equal(closed, true);
});

test('approvalJobs intercepts sandbox escalations without blocking', async () => {
  const events = new EventEmitter();
  const ctx = { on: (name, fn) => events.on(name, fn) };
  const agent = { id: 'a1', session: { header: {} } };
  const manager = createApprovalJobs({
    loadPipeline: async () => ({
      ToolExecutionPipeline: class {},
      executeToolBatch: async () => ({
        results: [{ result: { isError: false, value: { exitCode: 0, stdout: { text: 'ok' } } } }],
      }),
    }),
  });
  const exec = {
    name: 'bash',
    callId: 'c1',
    agent,
    arguments: { command: 'apt update', sandbox_permissions: 'danger-full-access', justification: 'install pkg' },
  };
  assert.equal(isEscalation(exec), true);
  const msg = manager.intercept(ctx, exec);
  assert.match(msg, /approval-1/);
  const view = await manager.read('a1', 'approval-1', { wait: true, timeoutMs: 1000 });
  assert.equal(view.job.status, 'completed');
  assert.match(view.text, /ok/);
});
