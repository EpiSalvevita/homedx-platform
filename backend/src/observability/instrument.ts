import { initSentry } from './sentry';

// Imported first in main.ts so error tracking is initialised before the app modules load.
initSentry();
