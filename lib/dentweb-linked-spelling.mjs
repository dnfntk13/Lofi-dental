import { createHash } from 'node:crypto';
import { hasConfirmedSlot, realPhone, provisionalIdentityReady } from './dentweb-job-identity.mjs';

// The clinic verified the spelling against the previous native reservation and
// both contacts. Pin the exact failed web revision, link and approved note.
// No patient identifiers or contact details belong in this source file.
const verifiedRevision = '2102ef4b8273cc55ee03d1ed5844b10d1b17b7ea7e066765bc7d54f2767bb4a8';

export function linkedSpelling(record, note) {
  if (!record || !note || typeof note !== 'string' || !Number.isInteger(record.dentwebReservationId)
      || record.dentwebReservationId <= 0 || record.cancelledAt || record.status === 'cancelled'
      || record.dentwebOperationId || record.dentwebReschedule || record.sharedPhoneIdentity
      || record.verifiedMessagingContact || (record.dentwebAction || 'upsert') !== 'upsert'
      || !realPhone(record) || !hasConfirmedSlot(record) || !provisionalIdentityReady(record)) return null;
  const fields = [record.id, record.dentwebReservationId, record.name, record.phone, record.email,
    record.date, record.time, record.durationMinutes, record.confirmedSlot.date, record.confirmedSlot.time,
    record.updatedAt, record.concerns, record.acquisition?.referrerHost, note];
  if (createHash('sha256').update(JSON.stringify(fields)).digest('hex') !== verifiedRevision) return null;
  return { name: record.name.replace(/\u00e9/g, 'e'), concerns: note };
}

// Consume the observed failure once. Never replace the web patient's name or
// accept a client-supplied alias. Only the outgoing agent job gets this spelling.
export function spellingRecoveryFilter(record, recovery) {
  if (!record || record.dentwebSyncStatus !== 'failed' || !record.dentwebSyncUpdatedAt
      || record.dentwebSyncUpdatedAt !== recovery?.failedAt
      || !record.dentwebSyncError?.includes('Linked reservation identity does not match the verified patient.')
      || !linkedSpelling(record, recovery.note)) return null;
  return { dentwebSyncStatus: 'failed', dentwebSyncUpdatedAt: recovery.failedAt,
    dentwebReservationId: record.dentwebReservationId, updatedAt: record.updatedAt,
    cancelledAt: null, name: record.name, email: record.email, phone: record.phone,
    date: record.date, time: record.time, confirmedSlot: record.confirmedSlot };
}
