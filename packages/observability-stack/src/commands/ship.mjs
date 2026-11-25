// Entry for `shipseat run observability-stack ship`.
import { main } from '../cli.mjs';

await main('ship', process.argv.slice(2));
