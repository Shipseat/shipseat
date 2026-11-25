// Entry for `shipseat run observability-stack smoke`.
import { main } from '../cli.mjs';

await main('smoke', process.argv.slice(2));
