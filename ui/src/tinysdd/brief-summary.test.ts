import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { briefSummary, MAX_SUMMARY_CHARS } from './brief-summary.js';

const OUTCOME = '## Outcome and boundaries\n\nThe `check` command prints changed pull requests.\nIt exits 1 when something changed.\n\nOut of scope: the watch command.\n';

describe('briefSummary', () => {
  it('shows the operator section as written, split at its two labels', () => {
    const text = `# Task brief: check\n\nStatus: draft\n\n## For the operator\n\nWrite plain words here.\n\nWhat gets built:\n\n- It prints the changed pull requests.\n- It can print JSON.\n\nDone when:\n\n- The 9 tests pass.\n\n${OUTCOME}`;
    assert.deepEqual(briefSummary(text), { source: 'operator', built: '- It prints the changed pull requests.\n- It can print JSON.', doneWhen: '- The 9 tests pass.' });
  });

  it('takes bold and heading labels, a label with text on its own line and any letter case', () => {
    const bold = briefSummary('## For the operator\n\n**What gets built:** a report page\n\n**Done when:**\n- it opens\n');
    assert.deepEqual(bold, { source: 'operator', built: 'a report page', doneWhen: '- it opens' });
    const heading = briefSummary('## For the operator\n\n### WHAT GETS BUILT\n- a\n\n### Done when\n- b\n');
    assert.deepEqual(heading, { source: 'operator', built: '- a', doneWhen: '- b' });
  });

  it('shows a section without labels whole, as what gets built', () => {
    assert.deepEqual(briefSummary('## For the operator\n\n- one\n- two\n\n## Next\n\ntext'), { source: 'operator', built: '- one\n- two', doneWhen: null });
  });

  it('keeps only "done when" when that is all the section has', () => {
    assert.deepEqual(briefSummary('## For the operator\n\nDone when:\n- it works\n'), { source: 'operator', built: '', doneWhen: '- it works' });
  });

  it('falls back to the first paragraph of the outcome for a brief without the section', () => {
    assert.deepEqual(briefSummary(`# Task brief: x\n\nStatus: draft\n\n${OUTCOME}\n## Sources\n\n- a`), {
      source: 'outcome',
      built: 'The `check` command prints changed pull requests.\nIt exits 1 when something changed.',
      doneWhen: null,
    });
  });

  it('falls back when the operator section is empty, and gives null when neither section has text', () => {
    assert.equal(briefSummary(`## For the operator\n\n\n${OUTCOME}`)?.source, 'outcome');
    assert.equal(briefSummary('# Only a title\n\n## Sources\n\nplain text'), null);
    assert.equal(briefSummary('## Outcome and boundaries\n\n\n## Sources\n\ntext'), null);
    assert.equal(briefSummary(''), null);
  });

  it('does not take a heading inside a code fence for a section, and ends a section at the next level-2 heading only', () => {
    const text = '## Outcome and boundaries\n\n```md\n## For the operator\n\nfake\n```\n\n## Next\n';
    assert.equal(briefSummary(text)?.source, 'outcome');
    const sub = briefSummary('## For the operator\n\nWhat gets built:\n- a\n\n### Notes\n\nstill inside\n\n## Other\n');
    assert.match(sub?.built ?? '', /still inside/u);
  });

  it('reads Windows line ends and cuts a long text', () => {
    assert.equal(briefSummary('## For the operator\r\n\r\nWhat gets built:\r\n- a\r\n')?.built, '- a');
    const long = briefSummary(`## Outcome and boundaries\n\n${'word '.repeat(600)}\n`);
    assert.ok((long?.built.length ?? 0) <= MAX_SUMMARY_CHARS);
    assert.equal(long?.built.endsWith('…'), true);
  });

  it('reads a brief shaped like the ones in a project: a "Task brief:" title, a Status line, then the outcome', () => {
    const real = [
      '# Task brief: check command on the command line',
      '',
      'Status: approved in conversation',
      '',
      '## Outcome and boundaries',
      '',
      'The command `check` reports every problem it finds and exits non-zero.',
      'It does not change any file.',
      '',
      'Out of scope: the editor plugin.',
      '',
      '## Sources and open decisions',
      '',
      '- docs/spec.md: the exit codes.',
      '',
    ].join('\n');
    assert.deepEqual(briefSummary(real), { source: 'outcome', built: 'The command `check` reports every problem it finds and exits non-zero.\nIt does not change any file.', doneWhen: null });
  });

  it('takes the text under the title, after the Status line, when a brief has no outcome section', () => {
    const summary = briefSummary('# Task brief: x\n\nStatus: draft\n\nIt adds a thing.\n\n## Sources\n\n- a\n');
    assert.equal(summary?.built, 'It adds a thing.');
    assert.equal(briefSummary('# Task brief: x\n\nStatus: draft\n\n## Sources\n\n- a\n'), null);
    assert.equal(briefSummary('## 1. Outcome and boundaries\n\nNumbered heading text.\n')?.built, 'Numbered heading text.');
  });
});
