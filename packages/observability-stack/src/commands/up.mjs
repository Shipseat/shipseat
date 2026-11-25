// Entry for `shipseat run observability-stack up`.
import { main } from '../cli.mjs';

await main('up', process.argv.slice(2));
