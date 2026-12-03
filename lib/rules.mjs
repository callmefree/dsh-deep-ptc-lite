import { MAX_PAUSE_SECONDS, programPauseIssue, shellPauseSeconds } from './sleep-lint.mjs';
import { steeringPending } from './reachable.mjs';

const SHELL_TOOLS = new Set(['bash', 'pwsh', 'zsh']);
const LATER = 'Run long work with run_in_background: true, continue independent steps, or end the turn to wait for completion.';

export function reachabilityText(config) {
  return `## Runtime reachability rules

- Foreground shell calls over ${config.foregroundSeconds} s or interrupted by a user message move to background jobs automatically.
- \`job_output\` waits end immediately when a user message arrives, and waiting again while unread is refused.
- Foreground pauses > ${MAX_PAUSE_SECONDS} s (sleep/Start-Sleep or awaited timers in \`run_code\`) and polling the same running job > ${config.maxPollsPerProgram} times in one \`run_code\` call are refused.
- Sandbox escalations return an \`approval-N\` job id immediately instead of blocking.
- \`ask_user_question\` waits at most ${config.maxQuestionSeconds} s (0 or negative timeouts refused) and yields immediately if the user sends a message instead.`;
}

export function reachabilityGuard(config, jobsOf = () => undefined, languageOf = () => undefined) {
  const polls = new Map();
  const countPoll = (rootCallId, jobId) => {
    const key = `${rootCallId}\u0000${jobId}`;
    const count = (polls.get(key) ?? 0) + 1;
    polls.delete(key);
    polls.set(key, count);
    if (polls.size > 500) polls.delete(polls.keys().next().value);
    return count;
  };
  return exec => {
    const args = exec.arguments ?? {};
    if (SHELL_TOOLS.has(exec.name) && args.run_in_background !== true && typeof args.command === 'string') {
      const seconds = shellPauseSeconds(args.command, exec.name === 'pwsh' ? 'powershell' : 'posix');
      if (seconds > MAX_PAUSE_SECONDS) {
        return `Deep PTC Lite refuses a ${seconds === Infinity ? 'endless' : `${seconds} s`} foreground pause. ${LATER}`;
      }
    }
    if (exec.name === 'run_code' && typeof args.code === 'string') {
      const issue = programPauseIssue(args.code, languageOf());
      if (issue) {
        return `Deep PTC Lite refuses run_code programs that wait (${issue}; pauses up to ${MAX_PAUSE_SECONDS} s are allowed). ${LATER}`;
      }
    }
    if (exec.name === 'job_output') {
      if (args.wait === true && steeringPending(exec.agent)) {
        return 'The user sent a new message. Stop waiting now, read the message, and answer it; the job keeps running.';
      }
      const nested = exec.rootCallId !== undefined && exec.rootCallId !== exec.callId;
      const job = nested ? jobsOf()?.list?.(exec.agent?.id)?.find(row => row.id === args.job_id) : undefined;
      if (job?.status === 'running' && countPoll(exec.rootCallId, args.job_id) > config.maxPollsPerProgram) {
        return `Deep PTC Lite refuses polling job ${args.job_id} again inside this run_code program. ${LATER}`;
      }
    }
    if (exec.name === 'ask_user_question' && typeof args.timeout === 'number'
      && !(args.timeout > 0 && args.timeout <= config.maxQuestionSeconds)) {
      return `Deep PTC Lite limits ask_user_question to 0 < timeout <= ${config.maxQuestionSeconds} seconds.`;
    }
    return undefined;
  };
}
