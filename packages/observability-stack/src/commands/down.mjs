// Entry for `shipseat run observability-stack down`.
import { main } from '../cli.mjs';

await main('down', process.argv.slice(2));
