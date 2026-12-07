import { GcpCoreError } from '@gcp-backstage/backstage-plugin-gcp-core-common';
import { errorSummary } from './errorSummary';

describe('errorSummary', () => {
  it('keeps the code and message of a suite error', () => {
    expect(errorSummary(new GcpCoreError('CONFLICT', 'budget changed'))).toBe(
      'CONFLICT: budget changed',
    );
  });
  it('drops the text of an unknown error', () => {
    expect(errorSummary(new Error('raw text from someone@example.com'))).toBe(
      'INTERNAL: Internal error',
    );
  });
});
