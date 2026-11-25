import { defineReadEngineConformance } from '../src/conformance.mjs';
import { createEngine } from '../src/engines/memory.mjs';

defineReadEngineConformance('memory', () => createEngine(), { rowsSql: 'select * from orders' });
defineReadEngineConformance('memory with sample blocking', () => createEngine({ engineOptions: { blocking: [{ blockerId: '1', blockedId: '2', waitMs: 10, resource: 'row' }] } }));
