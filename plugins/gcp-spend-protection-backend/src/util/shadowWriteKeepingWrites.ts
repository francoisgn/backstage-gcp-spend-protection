/**
 * gcp-core `shadowWrite`, with one difference (suite review class 3): when the external write succeeded and only the
 * audit row after it failed, the result is still "executed". The plain helper would rethrow, the caller would report
 * a failed write and retry it: a second budget, a second merge request. The audit failure is logged (code only) and
 * reported through `onAuditFailure`, so the job run counts it. gcp-core fixes this in its next pin; this wrapper is
 * then a no-op layer.
 */
import {
  shadowWrite,
  ShadowWriteOptions,
  ShadowWriteResult,
} from '@belayline/backstage-plugin-gcp-core-node';
import { errorSummary } from './errorSummary';

export async function shadowWriteKeepingWrites<T>(
  options: ShadowWriteOptions<T> & { onAuditFailure?: () => void },
): Promise<ShadowWriteResult<T>> {
  const { onAuditFailure, ...rest } = options;
  let wrote = false;
  const audit = rest.audit && {
    ...rest.audit,
    append: async (entry: Parameters<typeof rest.audit.append>[0]) => {
      try {
        await rest.audit!.append(entry);
      } catch (e) {
        if (!wrote) throw e;
        rest.logger.error(
          `audit row of ${rest.action} on ${
            rest.target
          } not written after a successful write: ${errorSummary(e)}`,
        );
        onAuditFailure?.();
      }
    },
  };
  return shadowWrite({
    ...rest,
    audit,
    write: async () => {
      const result = await rest.write();
      wrote = true;
      return result;
    },
  });
}
