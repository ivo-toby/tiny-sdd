/** Short explanations of TinySDD's own words, taken from the CLI help and the docs. Plain text; the page sets them as text. */
export interface HelpLine {
  readonly term?: string;
  readonly text: string;
}

export interface HelpTopic {
  readonly title: string;
  readonly lines: readonly HelpLine[];
}

const topic = (title: string, ...lines: readonly (string | HelpLine)[]): HelpTopic => ({ title, lines: lines.map((line) => (typeof line === 'string' ? { text: line } : line)) });

const WAITS = 'waits for you';

const STATUS_LINES: readonly HelpLine[] = [
  { term: WAITS, text: 'A decision is yours: approve the task, apply a finished run, or review an applied run.' },
  { term: 'running', text: 'A worker is working on it in a copy of the project. Your files are not touched.' },
  { term: 'ready', text: 'Approved, and every task it depends on is accepted. A worker can start.' },
  { term: 'blocked', text: 'It cannot start: a task it depends on is not accepted yet, or its review said blocked.' },
  { term: 'accepted', text: 'You reviewed the applied run and accepted it. The verdict binds the project files.' },
  { term: 'stale', text: 'It was accepted, but its inputs or files changed since. Review it again.' },
  { term: 'closed', text: 'No longer needed. It asks nothing of you.' },
  { term: 'superseded', text: 'Retired in favour of one or more replacement tasks.' },
];

const statusLine = (name: string): HelpLine => STATUS_LINES.find((line) => line.term === name) ?? { text: name };

export const HELP = {
  statuses: topic('Status', ...STATUS_LINES),
  'status:waits for you': topic('Waits for you', statusLine(WAITS)),
  'status:running': topic('Running', statusLine('running')),
  'status:ready': topic('Ready', statusLine('ready')),
  'status:blocked': topic('Blocked', statusLine('blocked')),
  'status:accepted': topic('Accepted', statusLine('accepted')),
  'status:stale': topic('Stale', statusLine('stale')),
  'status:closed': topic('Closed', statusLine('closed')),
  'status:superseded': topic('Superseded', statusLine('superseded')),
  'your-turn': topic('Your turn', 'These are the things only you can do: approve a task, start a worker, apply a finished run, review an applied run, accept a feature.', 'TinySDD does none of them on its own. Each step waits until you press its button.'),
  approve: topic('Approve', 'Approving says you read the task and let a worker be dispatched for it.', 'The approval binds the task as it is now: its brief, checks, allowed and protected paths and dependencies. If one of them changes, the approval goes stale and you approve again.', 'Approving does not start a worker.'),
  start: topic('Start a worker', 'Starts a worker in the background for this task. It works in a disposable copy of the project, not in your files, and hands back a candidate.', 'You can follow the run while it works, and stop it.'),
  go: topic('Go', 'Says you read the part and starts the worker, in one click. TinySDD records your name and note with the approval; it binds the brief, the checks and the paths as they are now.', 'If the worker cannot start, the approval stands. The card says so and offers to start the worker again.'),
  ok: topic('OK', 'Takes the files the worker built into your project and records that you accept them, with the newest review report as the evidence.', 'If recording fails after the files went in, the card says exactly that and you can press OK again: the files are not copied twice.'),
  'send-back': topic('Send it back', 'Writes your remark as a file in the folder of the task under docs/reviews/ in the project, records it as the reason this run was not accepted, and starts the worker again on top of what it built.'),
  stop: topic('Stop a worker', 'Ends the run with the outcome stopped. Its evidence and candidate are kept.'),
  apply: topic('Apply', 'Copies the files a finished run kept into your project folder. Do it before the review, because accepting binds the project files.', 'Applying does not accept anything.'),
  verify: topic('Verify', 'TinySDD runs the checks the task declared, in its own sandbox and not by the worker, against the files this run kept. The result is recorded with the run: passed or failed per check, and whether it still matches the files, the checks and the approval.', 'Verifying changes nothing in the project and records no verdict. It can take a few minutes.'),
  review: topic('Review', 'Records your verdict on an applied run, with a path to your evidence.', { term: 'accepted', text: 'binds the project files as they are now.' }, { term: 'revision', text: 'the run needs another pass.' }, { term: 'blocked', text: 'the task cannot go on as it is.' }),
  'accept-feature': topic('Accept feature', 'Records that the whole feature is accepted. When a feature integration check is enabled, TinySDD runs it first.'),
  run: topic('Run', 'One attempt of a worker at a task: its events, tool calls and check results, kept in the project. A task can have several runs.'),
  worker: topic('Worker', 'A named model setup from the project config. It does one bounded task in a copy of the project. It never applies or accepts anything.'),
  checks: topic('Checks', 'Commands that test the result of the task, for example a test run. The worker can run them while it works. They do not replace your review.'),
  allowed: topic('Allowed paths', 'The files the task is expected to produce or change. TinySDD records them with the task. They are not an exclusive list of what a worker may write.'),
  protected: topic('Protected paths', 'Files that must stay unchanged, for example tests or contracts. They are bound into the approval.'),
  dependencies: topic('Dependencies', 'Tasks that must be accepted before this one can start.'),
  brief: topic('Brief', 'The text that tells the worker what to do. It is a Markdown file in the project. Source shows it as written.'),
  'review-loop': topic(
    'Review loop',
    'A stronger model reviews the candidate of a finished run, round by round. Findings at or above the threshold go back to the worker as a revision; the worker runs again on the same task, and the reviewer looks again.',
    'The loop ends clean, at the round limit, or when something fails. It always ends with you: it never accepts on its own unless auto-accept is on and the checks pass.',
    'Every round writes a report under docs/reviews/ in the project. That is the only place the daemon writes in your project.',
    'Any action you take on the task yourself takes it out of the loop. You can stop the loop here at any time.',
  ),
  'review-classes': topic(
    'Finding classes',
    { term: 'P0', text: 'breaks the task or the project: wrong result, data loss, security.' },
    { term: 'P1', text: 'a clear defect against the brief.' },
    { term: 'P2', text: 'a real weakness that should be fixed: missing case, fragile code.' },
    { term: 'P3', text: 'a minor issue.' },
    { term: 'P4', text: 'a note or a matter of taste.' },
  ),
  'review-threshold': topic('Threshold', 'The loop sends findings back to the worker when their class is at or above the threshold. With P2, findings of class P0, P1 and P2 count; P3 and P4 are only listed in the report.', 'A review is clean when nothing reaches the threshold.'),
} as const satisfies Record<string, HelpTopic>;

export type HelpKey = keyof typeof HELP;

export function statusHelpKey(label: string): HelpKey {
  switch (label) {
    case 'waits for you':
      return 'status:waits for you';
    case 'running':
      return 'status:running';
    case 'ready':
      return 'status:ready';
    case 'blocked':
      return 'status:blocked';
    case 'accepted':
      return 'status:accepted';
    case 'stale':
      return 'status:stale';
    case 'closed':
      return 'status:closed';
    case 'superseded':
      return 'status:superseded';
    default:
      return 'statuses';
  }
}

export const FIRST_VISIT_HINT = 'TinySDD works one small task at a time. You approve a task, then start a worker; it edits a copy of the project, not your files. When it finishes, you apply the run and review it, and your verdict binds the files. Only the items in the Inbox need you, and every ? button explains the word next to it.';
