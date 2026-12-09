import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ProjectSettingsData, SettingsData } from '../../src/api/settings-contract.js';
import { appliedOf, buildPatch, confirmation, defaultFor, errorTarget, globalDraft, isDirty, labelOf, onOff, parseList, projectDraft, restartNotice } from './settings-model.js';

const APPLY: SettingsData['apply'] = { host: 'restart', port: 'restart', projectRoots: 'restart', 'review.threshold': 'live', 'controller.model': 'live', 'controller.idleMinutes': 'restart' };

function global(extra: Partial<SettingsData> = {}): SettingsData {
  return {
    host: '127.0.0.1',
    port: 4817,
    projectRoots: ['/work'],
    effectiveProjectRoots: ['/work'],
    controller: { provider: 'litellm', model: 'big', envPassthrough: ['A_KEY'] },
    reviewer: {},
    review: { threshold: 'P1' },
    documentReviewer: {},
    defaults: { controller: { piBin: 'pi', idleMinutes: 15, maxProcesses: 4 }, reviewer: { piBin: 'pi', timeoutMinutes: 30 }, documentReviewer: { piBin: 'pi', timeoutMinutes: 30 }, review: { enabled: false, threshold: 'P2', maxRounds: 3, maxQuestions: 8, autoAccept: false } },
    apply: APPLY,
    restartPending: [],
    ...extra,
  };
}

function project(overrides: ProjectSettingsData['overrides']): ProjectSettingsData {
  const none = { agent: 'pi' as const, provider: null, model: null, thinking: null };
  return { id: 'alpha', name: 'alpha', overrides, effective: { controller: none, reviewer: none, documentReviewer: none, review: { enabled: false, threshold: 'P2', maxRounds: 3, autoAccept: false, operator: null } }, available: true, workers: [] };
}

describe('the drafts', () => {
  it('shows the value in force for a bool and the threshold, and what is set for the rest', () => {
    const draft = globalDraft(global());
    assert.equal(draft['review.threshold'], 'P1');
    assert.equal(draft['review.enabled'], 'false');
    assert.equal(draft['review.autoAccept'], 'false');
    assert.equal(draft['controller.model'], 'big');
    assert.equal(draft['reviewer.model'], '');
    assert.equal(draft['controller.envPassthrough'], 'A_KEY');
    assert.equal(draft['projectRoots'], '/work');
    assert.equal(draft['port'], '4817');
  });

  it('leaves a project field empty when the project does not override it', () => {
    const draft = projectDraft(project({ controller: { model: 'small' }, reviewer: null, documentReviewer: null, review: { threshold: 'P0', enabled: true } }));
    assert.equal(draft['controller.model'], 'small');
    assert.equal(draft['controller.provider'], '');
    assert.equal(draft['reviewer.model'], '');
    assert.equal(draft['review.threshold'], 'P0');
    assert.equal(draft['review.enabled'], 'true');
    assert.equal(draft['review.autoAccept'], '');
    assert.equal('host' in draft, false);
  });
});

describe('buildPatch', () => {
  const saved = globalDraft(global());

  it('sends nothing when nothing changed, also after a value was switched back', () => {
    assert.deepEqual(buildPatch('global', saved, saved), { body: {}, changed: [] });
    assert.equal(isDirty('global', saved, { ...saved, 'review.enabled': 'true' }), true);
    assert.equal(isDirty('global', saved, { ...saved }), false);
  });

  it('sends only the changed keys, inside their section, with the right types', () => {
    const patch = buildPatch('global', saved, { ...saved, 'review.threshold': 'P3', 'review.maxRounds': '5', 'review.enabled': 'true', 'controller.model': 'huge', port: '4900' });
    assert.deepEqual(patch.body, { review: { threshold: 'P3', maxRounds: 5, enabled: true }, controller: { model: 'huge' }, port: 4900 });
    assert.deepEqual(patch.changed, ['controller.model', 'review.enabled', 'review.threshold', 'review.maxRounds', 'port']);
  });

  it('turns lists into arrays and an emptied list into null', () => {
    const roots = buildPatch('global', saved, { ...saved, projectRoots: '/a\n\n /b ', 'controller.envPassthrough': 'X_ONE, Y_TWO  Z' });
    assert.deepEqual(roots.body, { projectRoots: ['/a', '/b'], controller: { envPassthrough: ['X_ONE', 'Y_TWO', 'Z'] } });
    assert.deepEqual(buildPatch('global', saved, { ...saved, projectRoots: '', 'controller.envPassthrough': '' }).body, { projectRoots: null, controller: { envPassthrough: null } });
    assert.equal(isDirty('global', saved, { ...saved, projectRoots: '/work\n' }), false, 'a trailing line break is no change');
  });

  it('sends null for an override that was cleared, so the project follows the default again', () => {
    const before = projectDraft(project({ controller: { model: 'small', thinking: 'low' }, reviewer: null, documentReviewer: null, review: { threshold: 'P0', autoAccept: true } }));
    const patch = buildPatch('project', before, { ...before, 'controller.model': '', 'review.autoAccept': '', 'review.threshold': 'P4' });
    assert.deepEqual(patch.body, { controller: { model: null }, review: { autoAccept: null, threshold: 'P4' } });
  });

  it('sends a new project override and never a daemon field', () => {
    const before = projectDraft(project({ controller: null, reviewer: null, documentReviewer: null, review: null }));
    const patch = buildPatch('project', before, { ...before, 'reviewer.provider': 'litellm', 'reviewer.model': 'm', host: 'x', port: '1' });
    assert.deepEqual(patch.body, { reviewer: { provider: 'litellm', model: 'm' } });
  });

  it('sends host and port as typed when emptied or not a number, so the daemon names the problem', () => {
    assert.deepEqual(buildPatch('global', saved, { ...saved, host: '', port: '' }).body, { host: '', port: '' });
    assert.deepEqual(buildPatch('global', saved, { ...saved, port: 'abc' }).body, { port: 'abc' });
  });
});

describe('the agent of a role', () => {
  it('shows pi in force when none is saved, so switching back and forth is no change', () => {
    const saved = globalDraft(global());
    assert.equal(saved['controller.agent'], 'pi');
    assert.equal(saved['reviewer.agent'], 'pi');
    assert.equal(isDirty('global', saved, { ...saved, 'controller.agent': 'pi' }), false);
    assert.deepEqual(buildPatch('global', saved, { ...saved, 'reviewer.agent': 'claude', 'reviewer.model': 'opus' }).body, { reviewer: { agent: 'claude', model: 'opus' } });
    assert.equal(globalDraft(global({ controller: { agent: 'claude', model: 'opus' } }))['controller.agent'], 'claude');
  });

  it('is empty in a project that does not override it, and follows the agent of the daemon', () => {
    const none = { controller: null, reviewer: null, documentReviewer: null, review: null };
    assert.equal(projectDraft(project(none))['controller.agent'], '');
    assert.equal(defaultFor('controller.agent', global()), 'pi');
    assert.equal(defaultFor('controller.agent', global({ controller: { agent: 'claude' } })), 'claude');
    const before = projectDraft(project({ ...none, controller: { agent: 'claude' } }));
    assert.deepEqual(buildPatch('project', before, { ...before, 'controller.agent': '' }).body, { controller: { agent: null } });
    assert.equal(labelOf('controller.agent'), 'Controller agent');
  });
});

describe('errorTarget', () => {
  it('finds the field the message quotes', () => {
    assert.deepEqual(errorTarget('SETTINGS_REVIEW_INVALID', '"review.maxRounds" must be a whole number from 1 to 10'), { field: 'review.maxRounds', section: 'review' });
    assert.deepEqual(errorTarget('SETTINGS_CONTROLLER_INVALID', '"controller.thinking" must be one of off, low'), { field: 'controller.thinking', section: 'controller' });
    assert.deepEqual(errorTarget('SETTINGS_REVIEWER_INVALID', '"reviewer.model" must be a non-empty string'), { field: 'reviewer.model', section: 'reviewer' });
    assert.deepEqual(errorTarget('SETTINGS_CONTROLLER_INVALID', '"controller.agent" must be one of pi, claude'), { field: 'controller.agent', section: 'controller' });
  });

  it('maps the daemon codes to their field and falls back to the section', () => {
    assert.deepEqual(errorTarget('SETTINGS_HOST_INVALID', 'host must be an address'), { field: 'host', section: 'daemon' });
    assert.deepEqual(errorTarget('SETTINGS_PORT_INVALID', 'port must be 1 to 65535'), { field: 'port', section: 'daemon' });
    assert.deepEqual(errorTarget('SETTINGS_PROJECT_ROOTS_INVALID', 'each folder must be absolute'), { field: 'projectRoots', section: 'daemon' });
    assert.deepEqual(errorTarget('SETTINGS_CONTROLLER_INVALID', '"controller" must be an object'), { field: null, section: 'controller' });
    assert.deepEqual(errorTarget('SETTINGS_REVIEW_INVALID', 'unknown key "review.nothing"'), { field: null, section: 'review' });
    assert.deepEqual(errorTarget('CONFIG_INVALID', 'broken file'), { field: null, section: null });
  });
});

describe('what a save says', () => {
  it('splits live changes from the ones that wait for a restart', () => {
    assert.deepEqual(appliedOf('global', ['review.threshold', 'port', 'host'], APPLY), { live: ['review.threshold'], restart: ['port', 'host'] });
    assert.deepEqual(appliedOf('project', ['review.threshold', 'port'], APPLY), { live: ['review.threshold', 'port'], restart: [] }, 'a project override is always live');
  });

  it('writes one sentence naming both groups', () => {
    assert.equal(confirmation({ live: ['review.threshold'], restart: [] }), 'Saved. Live now (the next conversation or review uses it): Review threshold.');
    assert.equal(confirmation({ live: [], restart: ['port'] }), 'Saved. Needs a restart of the daemon: Port.');
    assert.match(confirmation({ live: ['controller.model'], restart: ['host', 'port'] }), /Live now .*: Controller model\. Needs a restart of the daemon: Host, Port\.$/u);
  });

  it('says nothing about a restart when none is pending, and names what is', () => {
    assert.equal(restartNotice([]), null);
    assert.match(restartNotice(['port', 'projectRoots']) ?? '', /not in use yet.*: Port, Folders that may hold projects\./u);
    assert.equal(labelOf('nothing.known'), 'nothing.known');
  });
});

describe('small helpers', () => {
  it('reads the default a project follows', () => {
    assert.equal(defaultFor('controller.model', global()), 'big');
    assert.equal(defaultFor('reviewer.model', global()), null);
    assert.equal(defaultFor('review.threshold', global()), 'P1');
    assert.equal(defaultFor('review.maxRounds', global()), '3');
    assert.equal(defaultFor('review.enabled', global()), 'false');
    assert.equal(defaultFor('host', global()), null);
    assert.equal(onOff('true'), 'on');
    assert.equal(onOff('false'), 'off');
    assert.equal(onOff(null), 'not set');
    assert.deepEqual(parseList(' a, b\nc ', /[\s,]+/u), ['a', 'b', 'c']);
  });
});
