// packages/backend/src/index.ts of your Backstage (New Backend System). gcp-core first: this plugin consumes its
// service (project resolver, BigQuery reader, GitOps, ITSM, shadowWrite).
import { createBackend } from '@backstage/backend-defaults';

const backend = createBackend();
// ... your other plugins
backend.add(import('@gcp-backstage/backstage-plugin-gcp-core-backend'));
backend.add(import('@gcp-backstage/backstage-plugin-gcp-spend-protection-backend'));
backend.start();
