/**
 * Phase 0 Security TDD Test Suite Specification for 24/7 Rides Firestore Rules.
 *
 * Documents and validates the "Dirty Dozen" adversarial payloads that MUST
 * receive PERMISSION_DENIED from firestore.rules.
 */

export interface DirtyDozenTestCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  actor: {
    uid: string | null;
    email?: string;
    emailVerified?: boolean;
  };
  payload?: Record<string, unknown>;
  expectedResult: 'PERMISSION_DENIED';
  enforcedByRule: string;
}

export const DIRTY_DOZEN_PAYLOADS: DirtyDozenTestCase[] = [
  {
    id: 1,
    name: 'Shadow Field Injection on User Profile Create',
    operation: 'create',
    path: '/users/uid_alice',
    actor: { uid: 'uid_alice', email: 'alice@example.com', emailVerified: true },
    payload: {
      uid: 'uid_alice',
      displayName: 'Alice',
      workspaceRole: 'rider',
      isAdmin: true,
      createdAt: 'REQUEST_TIME',
      updatedAt: 'REQUEST_TIME',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'isValidUserProfile() -> data.keys().hasOnly(...)',
  },
  {
    id: 2,
    name: 'Identity Spoofing on Profile Create',
    operation: 'create',
    path: '/users/uid_bob',
    actor: { uid: 'uid_alice', email: 'alice@example.com', emailVerified: true },
    payload: {
      uid: 'uid_bob',
      displayName: 'Fake Bob',
      workspaceRole: 'rider',
      createdAt: 'REQUEST_TIME',
      updatedAt: 'REQUEST_TIME',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'isOwner(userId) && data.uid == request.auth.uid',
  },
  {
    id: 3,
    name: 'Unverified Admin Email Spoofing',
    operation: 'get',
    path: '/admins/uid_admin',
    actor: { uid: 'uid_spoof', email: 'jshardy72@outlook.com', emailVerified: false },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'isBootstrappedAdmin() requires request.auth.token.email_verified == true',
  },
  {
    id: 4,
    name: 'Cross-User PII Blanket Read',
    operation: 'get',
    path: '/users/uid_bob/private/info',
    actor: { uid: 'uid_alice', email: 'alice@example.com', emailVerified: true },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'PII Split Collection restricts /private to isOwner(userId) || isAdmin()',
  },
  {
    id: 5,
    name: 'Orphaned Subcollection Write (Master Gate Bypass)',
    operation: 'create',
    path: '/users/uid_ghost/savedPlaces/place_1',
    actor: { uid: 'uid_ghost', email: 'ghost@example.com', emailVerified: true },
    payload: {
      ownerId: 'uid_ghost',
      label: 'Home',
      address: '30 N Diamond St, Mansfield, OH 44902',
      category: 'home',
      createdAt: 'REQUEST_TIME',
      updatedAt: 'REQUEST_TIME',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'Master Gate: exists(/databases/$(database)/documents/users/$(userId))',
  },
  {
    id: 6,
    name: 'Resource Exhaustion / Oversized Document ID Poisoning',
    operation: 'create',
    path: `/users/uid_alice/savedPlaces/${'a'.repeat(200)}`,
    actor: { uid: 'uid_alice', email: 'alice@example.com', emailVerified: true },
    payload: {
      ownerId: 'uid_alice',
      label: 'Home',
      address: '30 N Diamond St, Mansfield, OH 44902',
      category: 'home',
      createdAt: 'REQUEST_TIME',
      updatedAt: 'REQUEST_TIME',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'isValidId(placeId) enforces size() <= 128 && regex',
  },
  {
    id: 7,
    name: 'Value Poisoning on Whitelisted Update Field',
    operation: 'update',
    path: '/users/uid_alice',
    actor: { uid: 'uid_alice', email: 'alice@example.com', emailVerified: true },
    payload: {
      displayName: 'x'.repeat(250),
      updatedAt: 'REQUEST_TIME',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'isValidUserProfile(incoming()) enforces displayName.size() <= 100',
  },
  {
    id: 8,
    name: 'Client-Forged Timestamp',
    operation: 'create',
    path: '/rides/ride_1',
    actor: { uid: 'uid_alice', email: 'alice@example.com', emailVerified: true },
    payload: {
      rideRefId: 'ride_1',
      riderUid: 'uid_alice',
      pickupLabel: '30 N Diamond St',
      dropoffLabel: 'OhioHealth Mansfield',
      status: 'requested',
      paymentMethod: 'card',
      estimatedTotal: 15.5,
      distanceMiles: 3.2,
      isVip: false,
      createdAt: '2020-01-01T00:00:00Z',
      updatedAt: '2020-01-01T00:00:00Z',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'Temporal Integrity: incoming().createdAt == request.time',
  },
  {
    id: 9,
    name: 'Immutable Owner Tampering on Ride Update',
    operation: 'update',
    path: '/rides/ride_1',
    actor: { uid: 'uid_alice', email: 'alice@example.com', emailVerified: true },
    payload: {
      riderUid: 'uid_eve',
      updatedAt: 'REQUEST_TIME',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'Immortal Field: incoming().riderUid == existing().riderUid && affectedKeys().hasOnly(...)',
  },
  {
    id: 10,
    name: 'Terminal State Resurrection',
    operation: 'update',
    path: '/rides/ride_completed',
    actor: { uid: 'uid_alice', email: 'alice@example.com', emailVerified: true },
    payload: {
      status: 'in_progress',
      updatedAt: 'REQUEST_TIME',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'Terminal State Lock: existing().status != "completed" && existing().status != "cancelled"',
  },
  {
    id: 11,
    name: 'Unauthorized Ride List Scraping',
    operation: 'list',
    path: '/rides',
    actor: { uid: 'uid_alice', email: 'alice@example.com', emailVerified: true },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: 'allow list requires resource.data.riderUid == request.auth.uid || resource.data.driverUid == request.auth.uid',
  },
  {
    id: 12,
    name: 'Self-Assigned Admin Escalation',
    operation: 'create',
    path: '/admins/uid_alice',
    actor: { uid: 'uid_alice', email: 'alice@example.com', emailVerified: true },
    payload: {
      uid: 'uid_alice',
      grantedBy: 'uid_alice',
      createdAt: 'REQUEST_TIME',
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedByRule: '/admins/{adminId} create restricted strictly to isAdmin()',
  },
];
