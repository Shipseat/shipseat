// Demo worker: reads the task file, writes one note into the repository directory, writes the report file.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const task = JSON.parse(readFileSync(process.env.NIGHT_TRAIN_TASK, 'utf8'));
const file = join(task.constraints.repoDir, 'notes', `order-${task.item.id}.txt`);
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, `Packed order for: ${task.item.title}\n`);
writeFileSync(process.env.NIGHT_TRAIN_REPORT, JSON.stringify({
  outcome: 'done',
  summary: `Wrote a packing note for item ${task.item.id}`,
  filesChanged: [`notes/order-${task.item.id}.txt`],
  attemptNotes: ['Read the order, wrote the packing note'],
}));
