import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { unavailableFix } from './hints.js';
import { parseRoute, projectPath, taskPath } from './routes.js';

describe('parseRoute', () => {
  it('knows the three views', () => {
    assert.deepEqual(parseRoute('/'), { name: 'projects' });
    assert.deepEqual(parseRoute('/p/alpha'), { name: 'project', projectId: 'alpha' });
    assert.deepEqual(parseRoute('/p/alpha/t/T-003'), { name: 'task', projectId: 'alpha', taskId: 'T-003' });
    assert.deepEqual(parseRoute('/p/alpha/t/T-003/'), { name: 'task', projectId: 'alpha', taskId: 'T-003' });
  });

  it('decodes ids and refuses anything else', () => {
    assert.deepEqual(parseRoute('/p/my%20proj/t/a%2Fb'), { name: 'task', projectId: 'my proj', taskId: 'a/b' });
    for (const path of ['/x', '/p', '/p/a/t', '/p/a/x/b', '/p/a/t/b/c', '/p/%E0%A4%A']) {
      assert.deepEqual(parseRoute(path), { name: 'not-found' }, path);
    }
  });

  it('builds paths that parse back', () => {
    assert.equal(projectPath('a b'), '/p/a%20b');
    assert.deepEqual(parseRoute(taskPath('a b', 'x/y')), { name: 'task', projectId: 'a b', taskId: 'x/y' });
  });
});

describe('unavailableFix', () => {
  it('names the command that fixes each reason', () => {
    assert.equal(unavailableFix('PROJECT_NOT_INITIALISED', 'p', '/w/p'), 'tinysdd --project /w/p init');
    assert.equal(unavailableFix('PROJECT_NOT_A_GIT_REPO', 'p', '/w/p'), 'git -C /w/p init');
    assert.equal(unavailableFix('PROJECT_CONFIG_INVALID', 'p', '/w/p q'), "tinysdd --project '/w/p q' config validate");
    assert.equal(unavailableFix('PROJECT_PATH_MISSING', 'p', '/w/p'), 'tiny-sdd-ui project remove p');
    assert.equal(unavailableFix('SOMETHING_NEW', 'p', '/w/p'), null);
  });
});
