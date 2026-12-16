import 'dotenv/config';
import { inspectSetup, printSetupIssues } from '../src/setupConfig.js';

const setup = inspectSetup(process.env);
printSetupIssues(setup);
if (setup.errors.length) {
  process.exitCode = 1;
} else {
  console.log(`[Setup] Variable format looks good. Slash commands: ${setup.commandScope} registration.`);
  console.log('[Setup] Offline check only; bot login and database access have not been tested.');
}
