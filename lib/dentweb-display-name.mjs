import { dentwebIdentityReady, realPhone } from './dentweb-job-identity.mjs';
import { validateSharedPhoneIdentity } from './dentweb-shared-phone.mjs';

// The clinic's varchar name columns convert some Latin accents to their base
// letters and others to '?'. Only decompose Latin clusters, never the rest of
// the patient's name. This is an outbound representation, not an identity key.
export function dentwebDisplayName(name) {
  return String(name ?? '').trim().replace(/\p{Script=Latin}\p{M}*/gu, cluster =>
    cluster.normalize('NFD').replace(/(?=\p{M})\p{Diacritic}/gu, ''));
}

export function dentwebDisplayJob(job) {
  if (job.source === 'dentweb' || !['upsert', 'cancel'].includes(job.action)
      || !job.name || job.name.includes('@')) return job;
  const name = dentwebDisplayName(job.name);
  if (name === job.name) return job;

  // Preserve provisional and name-bound guest proofs. Do not turn an invalid
  // submission into a valid one by changing its spelling.
  if (!realPhone(job) && !job.email && !job.verifiedMessagingContact) return job;
  const projected = { ...job, name };
  if (!dentwebIdentityReady(job) || !dentwebIdentityReady(projected)) return job;
  if (job.sharedPhoneIdentity !== undefined) {
    // Reject mismatched evidence using the original names, even when the two
    // names would otherwise have the same display spelling. The agent rejects
    // invalid evidence on the unmodified job using its usual error path.
    try { validateSharedPhoneIdentity(job.sharedPhoneIdentity, job); }
    catch { return job; }
    projected.sharedPhoneIdentity = { ...job.sharedPhoneIdentity, name };
  }
  return projected;
}
