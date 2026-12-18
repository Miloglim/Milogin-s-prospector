import { createMockApi } from './api';

(window as unknown as { api: ReturnType<typeof createMockApi> }).api = createMockApi();
(window as unknown as { __PROSPECTOR_DEMO__: boolean }).__PROSPECTOR_DEMO__ = true;
