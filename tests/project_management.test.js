import { suite, test, assert } from './lib/harness.js';
import { boot } from './lib/app.js';

suite('project management');

function openHistory(a) {
  const proto = a.window.HTMLDialogElement.prototype;
  proto.showModal = function () { this.open = true; };
  proto.close = function () { this.remove(); };
  a.document.getElementById('m-recent').click();
}

function choose(a, prefix) {
  const button = [...a.document.querySelectorAll('#project-dialog button')].find(b => b.textContent.startsWith(prefix));
  assert.ok(button, `Missing action: ${prefix}`);
  button.click();
}

test('project copies require opt-in, respect cancelled replacements and clear without changing the active project', () => {
  const a = boot();
  try {
    const copies = () => a.ev('JSON.parse(localStorage.getItem(localProjectsKey))');
    a.ev(`PROJECT.name = 'Private'; renderAll(); markSaved(savePoint()); PROJECT.name = 'Draft'; renderAll()`);
    assert.equal(copies(), null);
    openHistory(a);
    choose(a, 'Enable');
    assert.equal(copies().draft.project.name, 'Draft');
    choose(a, 'Close');
    a.ev(`markSaved(savePoint()); PROJECT.name = 'Later'; renderAll()`);
    assert.equal(copies().recent[0].project.name, 'Draft');
    assert.equal(copies().draft.project.name, 'Later');
    openHistory(a);
    a.window.confirm = () => false;
    choose(a, 'Open copy');
    assert.equal(a.PROJECT.name, 'Later');
    choose(a, 'Close');
    a.document.getElementById('m-clear-projects').click();
    assert.ok(copies().draft);
    a.window.confirm = () => true;
    a.document.getElementById('m-clear-projects').click();
    assert.equal(a.PROJECT.name, 'Later');
    a.ev(`PROJECT.name = 'Another edit'; renderAll()`);
    assert.equal(copies(), null);
  } finally { a.close(); }
});

test('an earlier session’s draft survives edits until explicitly recovered, then remains unsaved', () => {
  const a = boot();
  try {
    a.ev(`localStorage.setItem(localProjectsKey, JSON.stringify({
      enabled: true, recent: [], draft: { id: 'previous', time: Date.now(), project: { ...projectObject(), name: 'Recovered' } }
    })); PROJECT.name = 'New work'; renderAll()`);
    openHistory(a);
    a.window.confirm = () => false;
    choose(a, 'Recover: Recovered');
    assert.equal(a.PROJECT.name, 'New work');
    a.window.confirm = () => true;
    choose(a, 'Recover: Recovered');
    assert.equal(a.PROJECT.name, 'Recovered');
    assert.ok(a.PROJECT.dirty);
    a.ev('markSaved(savePoint())');
    assert.equal(a.ev('JSON.parse(localStorage.getItem(localProjectsKey)).draft'), null);
  } finally { a.close(); }
});

test('comparison ignores save time, shows nested changes and never loads the other project', () => {
  const a = boot();
  try {
    a.ev(`PROJECT.name = 'Active'; renderAll()`);
    const before = a.ev('configurationKey()');
    assert.empty(a.ev(`projectChanges(yamlDump({ ...projectObject(), saved: 'yesterday' }))`));
    const changes = a.ev(`projectChanges(yamlDump({ ...projectObject(), name: 'Other', gpio_settings: { PAD: { label: 'LED' } } }))`);
    assert.ok(changes.includes('name: "Active" → "Other"'));
    assert.ok(changes.includes('gpio_settings › PAD › label: (not set) → "LED"'));
    assert.ok(a.ev(`(() => { try { projectChanges('not a project'); } catch { return true; } })()`));
    assert.equal(a.ev('configurationKey()'), before);
    assert.ok(a.PROJECT.dirty);
  } finally { a.close(); }
});
