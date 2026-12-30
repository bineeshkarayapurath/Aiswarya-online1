// Backward-compatible accessor for the master white-label configuration.
// Everything is sourced from src/config/clubConfig.js — the single file to
// edit when rebranding this template for another organization.
import { CLUB, clubConfig, featureEnabled, subcommitteeEnabled, moduleEnabled } from '../config/clubConfig';

export { CLUB, clubConfig, featureEnabled, subcommitteeEnabled, moduleEnabled };

export const normalizePhone = (v) => String(v || '').replace(/[^\d]/g, '');

// Login/reset intake: accept a bare 10-digit number, a 91-prefixed number, or a
// leading-zero national number and always send the canonical 10-digit form.
export const canonicalPhone = (v) => {
  let digits = normalizePhone(v);
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return digits;
};

// ALC-001 and ALC001 are the same membership ID in this deployment.
export const normalizeMembershipId = (v) =>
  String(v || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

export default clubConfig;