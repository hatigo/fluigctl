import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeExport, reviewProcess } from '../src/web/process-review.js';

const state = (seq: number, name: string) => `<ProcessState><processStatePK><companyId>1</companyId><sequence>${seq}</sequence></processStatePK><stateName>${name}</stateName></ProcessState>`;
const link = (from: number, to: number) => `<ProcessLink><initialStateSequence>${from}</initialStateSequence><finalStateSequence>${to}</finalStateSequence></ProcessLink>`;
const event = (id: string, code: string) => `<WorkflowProcessEvent><workflowProcessEventPK><eventId>${id}</eventId></workflowProcessEventPK><eventDescription>${code}</eventDescription></WorkflowProcessEvent>`;
const xml = (...parts: string[]) => `<?xml version="1.0" encoding="UTF-8"?><list>${parts.join('')}</list>`;

test('resume atividades, ligações e scripts que mudam em relação ao servidor', () => {
  const remote = xml(state(1, 'Início'), state(2, 'Aprovar'), state(3, 'Antiga'), link(1, 2), link(2, 3), event('beforeTaskSave', 'function a() {}\n'), event('servicetask9', 'x'), event('igual', 'same'));
  const local = xml(state(1, 'Início'), state(2, 'Aprovar pedido'), state(4, 'Nova'), link(1, 2), link(2, 4), event('beforeTaskSave', 'function a() { return 1; }\r\n'), event('servicetask7', 'y'), event('igual', 'same   '));
  const r = reviewProcess(local, remote);
  assert.deepEqual(r.states, { added: ['Nova (#4)'], removed: ['Antiga (#3)'], renamed: [{ from: 'Aprovar (#2)', to: 'Aprovar pedido (#2)' }] });
  assert.deepEqual(r.links, { added: 1, removed: 1 });
  assert.deepEqual(r.scripts.added, ['servicetask7']);
  assert.deepEqual(r.scripts.removed, ['servicetask9']);
  assert.equal(r.scripts.unchanged, 1, 'espaço no fim não conta como mudança');
  assert.deepEqual(r.scripts.changed, [{ id: 'beforeTaskSave', local: 'function a() { return 1; }', remote: 'function a() {}' }]);
});

test('versões iguais não mostram mudança', () => {
  const same = xml(state(1, 'A'), link(1, 1), event('e', 'c'));
  const r = reviewProcess(same, same);
  assert.deepEqual([r.states.added, r.states.removed, r.states.renamed, r.scripts.changed], [[], [], [], []]);
  assert.deepEqual(r.links, { added: 0, removed: 0 });
});

test('a exportação é decodificada pela codificação declarada', () => {
  assert.equal(decodeExport(Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><a>Aprova\xe7\xe3o</a>', 'latin1')), '<?xml version="1.0" encoding="ISO-8859-1"?><a>Aprovação</a>');
  assert.equal(decodeExport(Buffer.from('<a>Aprovação</a>', 'utf8')), '<a>Aprovação</a>');
  assert.equal(decodeExport(Buffer.from('<a>Aprova\xe7\xe3o</a>', 'latin1')), '<a>Aprovação</a>', 'sem declaração e UTF-8 inválido: Latin-1');
});
