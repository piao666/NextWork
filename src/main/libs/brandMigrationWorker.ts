import { parentPort, workerData } from 'worker_threads';

import { type BrandMigrationInput, migrateBrandUserData } from './brandDataMigration';

migrateBrandUserData(workerData as BrandMigrationInput, progress => parentPort?.postMessage(progress));
