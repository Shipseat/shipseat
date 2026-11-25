// Test worker. Behaviour is chosen with NT_MODE (allowed through worker.env).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const task = JSON.parse(readFileSync(process.env.NIGHT_TRAIN_TASK, 'utf8'));
const mode = process.env.NT_MODE ?? 'ok';
const repo = task.constraints.repoDir;
const report = (r) => writeFileSync(process.env.NIGHT_TRAIN_REPORT, typeof r === 'string' ? r : JSON.stringify(r));
const put = (rel, text) => { mkdirSync(dirname(join(repo, rel)), { recursive: true }); writeFileSync(join(repo, rel), text); };

if (mode === 'ok') {
  put(`notes/order-${task.item.id}.txt`, `packed ${task.item.title}\n`);
  report({ outcome: 'done', summary: 'packed the order', filesChanged: [`notes/order-${task.item.id}.txt`], attemptNotes: ['read the order', 'wrote the note'] });
} else if (mode === 'fail') {
  report({ outcome: 'failed', summary: `cannot parse the order (attempt ${task.attempt})`, filesChanged: [], attemptNotes: [`tried approach ${task.attempt}`] });
} else if (mode === 'garbage') {
  report('this is not json');
} else if (mode === 'badschema') {
  report({ outcome: 'done', summary: '', filesChanged: 'nope', attemptNotes: [] });
} else if (mode === 'none') {
  // writes nothing
} else if (mode === 'nofiles') {
  report({ outcome: 'done', summary: 'did nothing', filesChanged: [], attemptNotes: [] });
} else if (mode === 'escape') {
  report({ outcome: 'done', summary: 'bad path', filesChanged: ['../outside.txt'], attemptNotes: [] });
} else if (mode === 'crash') {
  process.stderr.write('first line\nboom: order table missing\n');
  process.exit(2);
} else if (mode === 'env') {
  put('envdump.json', JSON.stringify(Object.keys(process.env)));
  report({ outcome: 'done', summary: 'dumped env', filesChanged: ['envdump.json'], attemptNotes: [] });
} else if (mode === 'hang') {
  writeFileSync(join(repo, 'worker.pid'), String(process.pid));
  setInterval(() => {}, 1000);
}
