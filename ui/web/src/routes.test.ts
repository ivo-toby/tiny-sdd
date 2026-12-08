import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { unavailableFix } from './hints.js';
import { ADD_PATH, featurePath, ideaPath, loosePath, PROJECT_VIEWS, parseRoute, projectPath, repairPath, runPath, shellProjectId, taskPath, viewOfRoute, viewPath } from './routes.js';

describe('parseRoute', () => {
  it('knows the views', () => {
    assert.deepEqual(parseRoute('/'), { name: 'projects' });
    assert.deepEqual(parseRoute('/p/alpha'), { name: 'project', projectId: 'alpha', view: 'features' });
    assert.deepEqual(parseRoute('/add'), { name: 'add' });
    assert.deepEqual(parseRoute('/add/'), { name: 'add' });
    assert.deepEqual(parseRoute('/settings'), { name: 'settings' });
    assert.deepEqual(parseRoute('/settings/'), { name: 'settings' });
    assert.deepEqual(parseRoute('/p/alpha/repair'), { name: 'repair', projectId: 'alpha' });
    assert.deepEqual(parseRoute('/p/alpha/t/T-003'), { name: 'task', projectId: 'alpha', taskId: 'T-003' });
    assert.deepEqual(parseRoute('/p/alpha/t/T-003/'), { name: 'task', projectId: 'alpha', taskId: 'T-003' });
    assert.deepEqual(parseRoute('/p/alpha/r/worker-2026-12-01T10-00-05-000Z-abcd1234'), { name: 'run', projectId: 'alpha', runId: 'worker-2026-12-01T10-00-05-000Z-abcd1234' });
  });

  it('knows every view of a project by its own path, and the project address is the features board', () => {
    for (const view of PROJECT_VIEWS) {
      assert.deepEqual(parseRoute(`/p/alpha/${view}`), { name: 'project', projectId: 'alpha', view });
      assert.deepEqual(parseRoute(viewPath('alpha', view)), { name: 'project', projectId: 'alpha', view });
    }
    assert.equal(viewPath('alpha', 'features'), '/p/alpha');
    assert.equal(viewPath('alpha', 'inbox'), '/p/alpha/inbox');
    assert.equal(viewPath('a b', 'tasks'), '/p/a%20b/tasks');
    assert.deepEqual(parseRoute('/p/alpha/tasks/'), { name: 'project', projectId: 'alpha', view: 'tasks' });
    assert.deepEqual(parseRoute('/p/alpha/settings/x'), { name: 'not-found' });
  });

  it('places every route of a project under the navigation entry it belongs to', () => {
    const run = parseRoute('/p/alpha/r/worker-1');
    assert.equal(shellProjectId(run), 'alpha');
    assert.equal(viewOfRoute(run), 'runs');
    assert.equal(viewOfRoute(parseRoute('/p/alpha/t/T-1')), 'tasks');
    assert.equal(viewOfRoute(parseRoute('/p/alpha/c/c1')), 'features');
    assert.equal(viewOfRoute(parseRoute('/p/alpha/t/T-1/changes')), 'features');
    assert.equal(viewOfRoute(parseRoute('/p/alpha/usage')), 'usage');
    for (const path of ['/', '/add', '/settings', '/p/alpha/repair', '/nothing']) {
      assert.equal(shellProjectId(parseRoute(path)), null, path);
      assert.equal(viewOfRoute(parseRoute(path)), null, path);
    }
  });

  it('knows a feature page with or without a step, an idea and the parts without a feature, under the Features entry', () => {
    const route = parseRoute('/p/alpha/features/notify-me/slices');
    assert.deepEqual(route, { name: 'feature', projectId: 'alpha', feature: 'notify-me', step: 'slices' });
    assert.equal(viewOfRoute(route), 'features');
    assert.equal(shellProjectId(route), 'alpha');
    assert.deepEqual(parseRoute('/p/alpha/features/notify-me'), { name: 'feature', projectId: 'alpha', feature: 'notify-me', step: null });
    assert.equal(featurePath('alpha', 'notify me', 'brief'), '/p/alpha/features/notify%20me/brief');
    assert.deepEqual(parseRoute(featurePath('alpha', 'notify me', 'brief')), { name: 'feature', projectId: 'alpha', feature: 'notify me', step: 'brief' });
    assert.deepEqual(parseRoute(ideaPath('alpha', 'i1')), { name: 'idea', projectId: 'alpha', interview: 'i1' });
    assert.deepEqual(parseRoute(loosePath('alpha')), { name: 'loose', projectId: 'alpha' });
    for (const path of ['/p/alpha/features/x/plan', '/p/alpha/features/x/brief/y']) {
      assert.deepEqual(parseRoute(path), { name: 'not-found' }, path);
    }
  });

  it('decodes ids and refuses anything else', () => {
    assert.deepEqual(parseRoute('/p/my%20proj/t/a%2Fb'), { name: 'task', projectId: 'my proj', taskId: 'a/b' });
    for (const path of ['/x', '/p', '/p/a/t', '/p/a/x/b', '/p/a/t/b/c', '/p/a/r', '/p/a/r/b/c', '/p/%E0%A4%A', '/add/x', '/settings/x', '/p/a/repair/x']) {
      assert.deepEqual(parseRoute(path), { name: 'not-found' }, path);
    }
  });

  it('builds paths that parse back', () => {
    assert.equal(projectPath('a b'), '/p/a%20b');
    assert.deepEqual(parseRoute(taskPath('a b', 'x/y')), { name: 'task', projectId: 'a b', taskId: 'x/y' });
    assert.deepEqual(parseRoute(repairPath('a b')), { name: 'repair', projectId: 'a b' });
    assert.deepEqual(parseRoute(ADD_PATH), { name: 'add' });
    assert.deepEqual(parseRoute(runPath('a b', 'worker-1')), { name: 'run', projectId: 'a b', runId: 'worker-1' });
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
