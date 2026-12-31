import { afterEach, beforeEach } from 'vitest';
// Deep-imported, not via the `__testutils__` barrel: the barrel re-exports
// `acp-fixtures`, whose core imports would pull `ai` (and freeze the root
// setup's `streamText` mock over every test file's own `vi.mock('ai')`)
// before the test file's mocks are registered.
import {
  teardownApplicationLogFixture,
  useApplicationLogFixture,
} from './src/__testutils__/log-fixture';

beforeEach(useApplicationLogFixture);
afterEach(teardownApplicationLogFixture);
