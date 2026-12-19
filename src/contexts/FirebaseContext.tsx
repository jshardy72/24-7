import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import {
  auth,
  BLUEPRINT_LIMITS,
  clampString,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
  sanitizeId,
  sanitizePhone,
} from '../firebase';

export interface CloudUserProfile {
  uid: string;
  displayName: string;
  photoURL?: string;
  workspaceRole: 'rider' | 'driver';
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface CloudUserPrivateInfo {
  uid: string;
  email: string;
  phone?: string;
  homeAddress?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface CloudSavedPlace {
  id: string;
  ownerId: string;
  label: string;
  address: string;
  category: 'home' | 'work' | 'medical' | 'other';
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export type CloudRideStatus =
  | 'requested'
  | 'accepted'
  | 'arrived'
  | 'in_progress'
  | 'completed'
  | 'cancelled';

export interface CloudRideReceipt {
  id: string;
  rideRefId: string;
  riderUid: string;
  driverUid?: string;
  pickupLabel: string;
  dropoffLabel: string;
  status: CloudRideStatus;
  paymentMethod: 'card' | 'cash';
  estimatedTotal: number;
  distanceMiles: number;
  isVip: boolean;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface SyncRideInput {
  id: string;
  pickupAddress: string;
  dropoffAddress: string;
  status: string;
  paymentMethod: 'card' | 'cash';
  estimatedTotal: number;
  distanceMiles: number;
  isVip: boolean;
}

export interface CloudStaffRosterRecord {
  staffId: string;
  name: string;
  phone: string;
  email: string;
  role: 'driver' | 'admin' | 'co_admin';
  adminTitle: string;
  classification: 'driver_only' | 'admin_only' | 'driver_and_admin';
  isAlsoDriver: boolean;
  isBanned: boolean;
  employmentStatus:
    | 'active'
    | 'new_hire'
    | 'temp_driver'
    | 'suspended'
    | 'terminated'
    | 'voluntary_quit'
    | 'voluntary_termination'
    | 'rehireable_termination';
  vehicleMake: string;
  vehicleModel: string;
  vehicleYear: number;
  vehicleColor: string;
  licensePlate: string;
  driverLicenseNumber: string;
  driverDob: string;
  licenseExpiry: string;
  insuranceCompanyName: string;
  insurancePolicyNumber: string;
  insuranceCoverageStart: string;
  insuranceExpiry: string;
  registrationExpiry: string;
  regularRidesApproved: boolean;
  vipRidesApproved: boolean;
  vipOnly: boolean;
  subcontractorAcknowledged: boolean;
  updatedByUid: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
  updatedAtMs?: number;
}

export type SaveCloudStaffInput = Omit<
  CloudStaffRosterRecord,
  'updatedByUid' | 'createdAt' | 'updatedAt' | 'updatedAtMs'
>;

export interface CloudRiderDirectoryRecord {
  riderId: string;
  name: string;
  phone: string;
  email: string;
  homeAddress: string;
  billingAddress: string;
  isVip: boolean;
  mjsddsEnabled?: boolean;
  mjsddsDiscountAmount?: number;
  isBlocked: boolean;
  isBanned: boolean;
  unpaidBalance: number;
  referredByName: string;
  passwordHash?: string;
  mustChangePassword?: boolean;
  cardLast4?: string;
  cardBrand?: string;
  cardAuthorized?: boolean;
  preferredDriverId?: string;
  updatedByUid: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
  updatedAtMs?: number;
}

export type SaveCloudRiderInput = Omit<
  CloudRiderDirectoryRecord,
  'updatedByUid' | 'createdAt' | 'updatedAt' | 'updatedAtMs'
>;

export interface CloudScheduledRideRecord {
  rideId: string;
  riderId: string;
  riderName: string;
  riderPhone: string;
  isGuest: boolean;
  driverId: string;
  driverName: string;
  requestedDriverId: string;
  pickupAddress: string;
  pickupLat: number;
  pickupLng: number;
  dropoffAddress: string;
  dropoffLat: number;
  dropoffLng: number;
  scheduledFor: string;
  scheduledAccepted: boolean;
  scheduledAcceptedAt: string;
  scheduledDispatchLeadMinutes: number;
  status:
    | 'pending_admin_approval'
    | 'requested'
    | 'accepted'
    | 'queued'
    | 'arrived'
    | 'in_progress'
    | 'at_stop'
    | 'completed'
    | 'cancelled_rider'
    | 'cancelled_driver';
  paymentMethod: 'card' | 'cash';
  distanceMiles: number;
  durationMinutes: number;
  pickupDistanceFromMansfield: number;
  dropoffDistanceFromMansfield: number;
  baseMileageFee: number;
  baseTimeFee: number;
  pickupZoneFee: number;
  dropoffZoneFee: number;
  needsCarSeat: boolean;
  carSeatFee: number;
  outOfRangeFee: number;
  bookingFee: number;
  discountType: string;
  discountAmount: number;
  tipAmount: number;
  totalFare: number;
  driverShare: number;
  companyShare: number;
  receiptNumber: string;
  businessDate: string;
  bookedAt: string;
  updatedByUid: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
  updatedAtMs?: number;
}

export type SaveCloudScheduledRideInput = Omit<
  CloudScheduledRideRecord,
  'updatedByUid' | 'createdAt' | 'updatedAt' | 'updatedAtMs'
>;

export interface CloudDeletedAccountTombstone {
  tombstoneId: string;
  accountId: string;
  accountType: 'rider' | 'staff';
  phoneDigits: string;
  name: string;
  deletedBy: string;
  updatedByUid: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
  updatedAtMs?: number;
}

export type SaveCloudDeletedAccountInput = {
  accountId: string;
  accountType: 'rider' | 'staff';
  phone?: string;
  phoneDigits?: string;
  name?: string;
  deletedBy?: string;
};

export interface CloudRideLedgerRecord {
  rideId: string;
  riderId: string;
  riderName: string;
  riderPhone: string;
  isGuest: boolean;
  isScheduled: boolean;
  scheduledFor: string;
  driverId: string;
  driverName: string;
  pickupAddress: string;
  pickupLat: number;
  pickupLng: number;
  dropoffAddress: string;
  dropoffLat: number;
  dropoffLng: number;
  status:
    | 'pending_admin_approval'
    | 'requested'
    | 'accepted'
    | 'queued'
    | 'arrived'
    | 'in_progress'
    | 'at_stop'
    | 'completed'
    | 'cancelled_rider'
    | 'cancelled_driver';
  paymentMethod: 'card' | 'cash';
  paymentProvider: 'card' | 'cash' | 'square';
  cardLast4: string;
  cardBrand: string;
  squarePaymentId: string;
  squareReceiptUrl: string;
  distanceMiles: number;
  durationMinutes: number;
  discountType: string;
  discountAmount: number;
  tipAmount: number;
  totalFare: number;
  driverShare: number;
  companyShare: number;
  refundAmount: number;
  receiptNumber: string;
  businessDate: string;
  bookedAt: string;
  completedAt: string;
  updatedByUid: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
  updatedAtMs?: number;
}

export type SaveCloudRideLedgerInput = Omit<
  CloudRideLedgerRecord,
  'updatedByUid' | 'createdAt' | 'updatedAt' | 'updatedAtMs'
>;

interface FirebaseContextValue {
  user: User | null;
  authReady: boolean;
  authBusy: boolean;
  authError: string | null;
  isCloudAdminVerified: boolean;
  profile: CloudUserProfile | null;
  privateInfo: CloudUserPrivateInfo | null;
  savedPlaces: CloudSavedPlace[];
  cloudRides: CloudRideReceipt[];
  cloudStaffRoster: CloudStaffRosterRecord[];
  cloudStaffLoaded: boolean;
  cloudRiderDirectory: CloudRiderDirectoryRecord[];
  cloudRidersLoaded: boolean;
  cloudScheduledRides: CloudScheduledRideRecord[];
  cloudScheduledRidesLoaded: boolean;
  cloudDeletedAccounts: CloudDeletedAccountTombstone[];
  cloudDeletedAccountsLoaded: boolean;
  cloudRideLedger: CloudRideLedgerRecord[];
  cloudRideLedgerLoaded: boolean;
  signInWithGoogle: () => Promise<void>;
  signOutFirebase: () => Promise<void>;
  updateWorkspaceRole: (role: 'rider' | 'driver') => Promise<void>;
  savePrivateInfo: (input: { phone: string; homeAddress: string }) => Promise<void>;
  addSavedPlace: (input: {
    label: string;
    address: string;
    category: 'home' | 'work' | 'medical' | 'other';
  }) => Promise<void>;
  removeSavedPlace: (placeId: string) => Promise<void>;
  syncRideReceipt: (ride: SyncRideInput) => Promise<void>;
  saveCloudStaffRecord: (record: SaveCloudStaffInput) => Promise<boolean>;
  deleteCloudStaffRecord: (staffId: string) => Promise<boolean>;
  saveCloudRiderRecord: (record: SaveCloudRiderInput) => Promise<boolean>;
  deleteCloudRiderRecord: (riderId: string) => Promise<boolean>;
  saveCloudScheduledRideRecord: (record: SaveCloudScheduledRideInput) => Promise<boolean>;
  deleteCloudScheduledRideRecord: (rideId: string) => Promise<boolean>;
  saveCloudDeletedAccountTombstone: (record: SaveCloudDeletedAccountInput) => Promise<boolean>;
  saveCloudRideLedgerRecord: (record: SaveCloudRideLedgerInput) => Promise<boolean>;
  deleteCloudRideLedgerRecord: (rideId: string) => Promise<boolean>;
}

const FirebaseContext = createContext<FirebaseContextValue | null>(null);

function normalizeRideStatus(raw: string): CloudRideStatus {
  if (
    raw === 'requested' ||
    raw === 'accepted' ||
    raw === 'arrived' ||
    raw === 'in_progress' ||
    raw === 'completed' ||
    raw === 'cancelled'
  ) {
    return raw;
  }
  if (raw === 'at_stop') return 'in_progress';
  if (raw === 'queued') return 'accepted';
  return 'requested';
}

export function FirebaseProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [profileBootstrapped, setProfileBootstrapped] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [profile, setProfile] = useState<CloudUserProfile | null>(null);
  const [privateInfo, setPrivateInfo] = useState<CloudUserPrivateInfo | null>(null);
  const [savedPlaces, setSavedPlaces] = useState<CloudSavedPlace[]>([]);
  const [cloudRides, setCloudRides] = useState<CloudRideReceipt[]>([]);
  const [cloudStaffRoster, setCloudStaffRoster] = useState<CloudStaffRosterRecord[]>([]);
  const [cloudStaffLoaded, setCloudStaffLoaded] = useState(false);
  const [cloudRiderDirectory, setCloudRiderDirectory] = useState<CloudRiderDirectoryRecord[]>([]);
  const [cloudRidersLoaded, setCloudRidersLoaded] = useState(false);
  const [cloudScheduledRides, setCloudScheduledRides] = useState<CloudScheduledRideRecord[]>([]);
  const [cloudScheduledRidesLoaded, setCloudScheduledRidesLoaded] = useState(false);
  const [cloudDeletedAccounts, setCloudDeletedAccounts] = useState<CloudDeletedAccountTombstone[]>([]);
  const [cloudDeletedAccountsLoaded, setCloudDeletedAccountsLoaded] = useState(false);
  const [cloudRideLedger, setCloudRideLedger] = useState<CloudRideLedgerRecord[]>([]);
  const [cloudRideLedgerLoaded, setCloudRideLedgerLoaded] = useState(false);
  const scheduledRideWriteQueueRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const rideLedgerWriteQueueRef = useRef<Map<string, Promise<boolean>>>(new Map());

  const isCloudAdminVerified = Boolean(
    user && user.emailVerified && user.email?.toLowerCase() === 'jshardy72@outlook.com'
  );

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        setProfileBootstrapped(false);
        setProfile(null);
        setPrivateInfo(null);
        setSavedPlaces([]);
        setCloudRides([]);
        setCloudStaffRoster([]);
        setCloudStaffLoaded(false);
        setCloudRiderDirectory([]);
        setCloudRidersLoaded(false);
        setCloudScheduledRides([]);
        setCloudScheduledRidesLoaded(false);
        setCloudDeletedAccounts([]);
        setCloudDeletedAccountsLoaded(false);
        setCloudRideLedger([]);
        setCloudRideLedgerLoaded(false);
      }
    });
    return () => unsubscribe();
  }, []);

  // Ensure /users/{uid} exists BEFORE attaching Master-Gate subcollection listeners
  useEffect(() => {
    if (!authReady || !user) return;
    let cancelled = false;

    const bootstrapUserDocuments = async () => {
      const uid = user.uid;
      const userPath = `users/${uid}`;
      const userDocRef = doc(db, 'users', uid);

      try {
        const existingProfile = await getDoc(userDocRef);
        if (!existingProfile.exists()) {
          const displayName =
            clampString(user.displayName || user.email?.split('@')[0] || '24/7 Rider', BLUEPRINT_LIMITS.displayNameMaxLength) ||
            '24/7 Rider';
          const payload: Record<string, unknown> = {
            uid,
            displayName,
            workspaceRole: 'rider',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          if (user.photoURL) {
            payload.photoURL = clampString(user.photoURL, BLUEPRINT_LIMITS.photoURLMaxLength);
          }
          await setDoc(userDocRef, payload);
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, userPath);
      }

      const privatePath = `users/${uid}/private/info`;
      const privateDocRef = doc(db, 'users', uid, 'private', 'info');
      try {
        const existingPrivate = await getDoc(privateDocRef);
        if (!existingPrivate.exists()) {
          const email = clampString(user.email || `${uid}@users.local`, BLUEPRINT_LIMITS.emailMaxLength);
          await setDoc(privateDocRef, {
            uid,
            email,
            phone: '',
            homeAddress: '',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, privatePath);
      }

      if (!cancelled) {
        setProfileBootstrapped(true);
      }
    };

    void bootstrapUserDocuments().catch((err) => {
      if (!cancelled) {
        setAuthError(err instanceof Error ? err.message : 'Unable to initialize Firebase profile.');
      }
    });

    return () => {
      cancelled = true;
    };
  }, [authReady, user]);

  // Attach real-time Firestore listeners ONLY after auth is ready and user profile is bootstrapped
  useEffect(() => {
    if (!authReady || !user || !profileBootstrapped) return;
    const uid = user.uid;

    const profilePath = `users/${uid}`;
    const unsubProfile = onSnapshot(
      doc(db, 'users', uid),
      (snap) => {
        if (snap.exists()) {
          setProfile(snap.data() as CloudUserProfile);
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, profilePath);
      }
    );

    const privatePath = `users/${uid}/private/info`;
    const unsubPrivate = onSnapshot(
      doc(db, 'users', uid, 'private', 'info'),
      (snap) => {
        if (snap.exists()) {
          setPrivateInfo(snap.data() as CloudUserPrivateInfo);
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, privatePath);
      }
    );

    const placesPath = `users/${uid}/savedPlaces`;
    const placesQuery = query(collection(db, 'users', uid, 'savedPlaces'), where('ownerId', '==', uid));
    const unsubPlaces = onSnapshot(
      placesQuery,
      (snap) => {
        const next: CloudSavedPlace[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<CloudSavedPlace, 'id'>),
        }));
        setSavedPlaces(next);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, placesPath);
      }
    );

    const ridesPath = 'rides';
    const ridesQuery = query(collection(db, 'rides'), where('riderUid', '==', uid));
    const unsubRides = onSnapshot(
      ridesQuery,
      (snap) => {
        const next: CloudRideReceipt[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<CloudRideReceipt, 'id'>),
        }));
        setCloudRides(next);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, ridesPath);
      }
    );

    let unsubStaff: (() => void) | null = null;
    let unsubRiders: (() => void) | null = null;
    let unsubScheduled: (() => void) | null = null;
    let unsubDeletedAccounts: (() => void) | null = null;
    let unsubRideLedger: (() => void) | null = null;
    if (isCloudAdminVerified) {
      const readTimestampMs = (ts: unknown): number => {
        if (!ts) return 0;
        if (typeof (ts as { toMillis?: () => number }).toMillis === 'function') {
          try {
            return Number((ts as { toMillis: () => number }).toMillis()) || 0;
          } catch {
            return 0;
          }
        }
        if (typeof (ts as { seconds?: number }).seconds === 'number') {
          return Math.round((ts as { seconds: number }).seconds * 1000);
        }
        return 0;
      };

      const staffPath = 'staffRoster';
      unsubStaff = onSnapshot(
        query(collection(db, 'staffRoster'), limit(500)),
        (snap) => {
          const next: CloudStaffRosterRecord[] = snap.docs.map((d) => {
            const raw = d.data() as CloudStaffRosterRecord;
            return {
              ...raw,
              staffId: d.id,
              updatedAtMs: readTimestampMs(raw.updatedAt) || readTimestampMs(raw.createdAt),
            };
          });
          setCloudStaffRoster(next);
          setCloudStaffLoaded(true);
        },
        (error) => {
          setCloudStaffLoaded(true);
          handleFirestoreError(error, OperationType.LIST, staffPath);
        }
      );

      const ridersPath = 'riderDirectory';
      unsubRiders = onSnapshot(
        query(collection(db, 'riderDirectory'), limit(500)),
        (snap) => {
          const next: CloudRiderDirectoryRecord[] = snap.docs.map((d) => {
            const raw = d.data() as CloudRiderDirectoryRecord;
            return {
              ...raw,
              riderId: d.id,
              updatedAtMs: readTimestampMs(raw.updatedAt) || readTimestampMs(raw.createdAt),
            };
          });
          setCloudRiderDirectory(next);
          setCloudRidersLoaded(true);
        },
        (error) => {
          setCloudRidersLoaded(true);
          handleFirestoreError(error, OperationType.LIST, ridersPath);
        }
      );

      const scheduledPath = 'scheduledRides';
      unsubScheduled = onSnapshot(
        query(collection(db, 'scheduledRides'), limit(500)),
        (snap) => {
          const next: CloudScheduledRideRecord[] = snap.docs.map((d) => {
            const raw = d.data() as CloudScheduledRideRecord;
            return {
              ...raw,
              rideId: d.id,
              updatedAtMs: readTimestampMs(raw.updatedAt) || readTimestampMs(raw.createdAt),
            };
          });
          setCloudScheduledRides(next);
          setCloudScheduledRidesLoaded(true);
        },
        (error) => {
          setCloudScheduledRidesLoaded(true);
          handleFirestoreError(error, OperationType.LIST, scheduledPath);
        }
      );

      const deletedPath = 'deletedAccounts';
      unsubDeletedAccounts = onSnapshot(
        query(collection(db, 'deletedAccounts'), limit(500)),
        (snap) => {
          const next: CloudDeletedAccountTombstone[] = snap.docs.map((d) => {
            const raw = d.data() as CloudDeletedAccountTombstone;
            return {
              ...raw,
              tombstoneId: d.id,
              updatedAtMs: readTimestampMs(raw.updatedAt) || readTimestampMs(raw.createdAt),
            };
          });
          setCloudDeletedAccounts(next);
          setCloudDeletedAccountsLoaded(true);
        },
        (error) => {
          setCloudDeletedAccountsLoaded(true);
          handleFirestoreError(error, OperationType.LIST, deletedPath);
        }
      );

      const rideLedgerPath = 'rideLedger';
      unsubRideLedger = onSnapshot(
        query(collection(db, 'rideLedger'), limit(500)),
        (snap) => {
          const next: CloudRideLedgerRecord[] = snap.docs.map((d) => {
            const raw = d.data() as CloudRideLedgerRecord;
            return {
              ...raw,
              rideId: d.id,
              updatedAtMs: readTimestampMs(raw.updatedAt) || readTimestampMs(raw.createdAt),
            };
          });
          setCloudRideLedger(next);
          setCloudRideLedgerLoaded(true);
        },
        (error) => {
          setCloudRideLedgerLoaded(true);
          handleFirestoreError(error, OperationType.LIST, rideLedgerPath);
        }
      );
    } else {
      setCloudStaffRoster([]);
      setCloudStaffLoaded(false);
      setCloudRiderDirectory([]);
      setCloudRidersLoaded(false);
      setCloudScheduledRides([]);
      setCloudScheduledRidesLoaded(false);
      setCloudDeletedAccounts([]);
      setCloudDeletedAccountsLoaded(false);
      setCloudRideLedger([]);
      setCloudRideLedgerLoaded(false);
    }

    return () => {
      unsubProfile();
      unsubPrivate();
      unsubPlaces();
      unsubRides();
      if (unsubStaff) unsubStaff();
      if (unsubRiders) unsubRiders();
      if (unsubScheduled) unsubScheduled();
      if (unsubDeletedAccounts) unsubDeletedAccounts();
      if (unsubRideLedger) unsubRideLedger();
    };
  }, [authReady, user, profileBootstrapped, isCloudAdminVerified]);

  const signInWithGoogle = useCallback(async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Google sign-in failed.';
      setAuthError(msg);
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const signOutFirebase = useCallback(async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      await signOut(auth);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Sign-out failed.';
      setAuthError(msg);
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const updateWorkspaceRole = useCallback(
    async (role: 'rider' | 'driver') => {
      if (!user) return;
      const path = `users/${user.uid}`;
      try {
        await updateDoc(doc(db, 'users', user.uid), {
          workspaceRole: role,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, path);
      }
    },
    [user]
  );

  const savePrivateInfo = useCallback(
    async (input: { phone: string; homeAddress: string }) => {
      if (!user) return;
      const path = `users/${user.uid}/private/info`;
      const phone = sanitizePhone(input.phone);
      const homeAddress = clampString(input.homeAddress, BLUEPRINT_LIMITS.homeAddressMaxLength);
      try {
        await updateDoc(doc(db, 'users', user.uid, 'private', 'info'), {
          phone,
          homeAddress,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, path);
      }
    },
    [user]
  );

  const addSavedPlace = useCallback(
    async (input: {
      label: string;
      address: string;
      category: 'home' | 'work' | 'medical' | 'other';
    }) => {
      if (!user) return;
      const label = clampString(input.label, BLUEPRINT_LIMITS.placeLabelMaxLength);
      const address = clampString(input.address, BLUEPRINT_LIMITS.placeAddressMaxLength);
      if (label.length < 1 || address.length < BLUEPRINT_LIMITS.placeAddressMinLength) {
        throw new Error('Please provide a label and an address of at least 3 characters.');
      }
      const placeId = sanitizeId(`place_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
      const path = `users/${user.uid}/savedPlaces/${placeId}`;
      try {
        await setDoc(doc(db, 'users', user.uid, 'savedPlaces', placeId), {
          ownerId: user.uid,
          label,
          address,
          category: input.category,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, path);
      }
    },
    [user]
  );

  const removeSavedPlace = useCallback(
    async (placeId: string) => {
      if (!user) return;
      const safeId = sanitizeId(placeId);
      const path = `users/${user.uid}/savedPlaces/${safeId}`;
      try {
        await deleteDoc(doc(db, 'users', user.uid, 'savedPlaces', safeId));
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, path);
      }
    },
    [user]
  );

  const syncRideReceipt = useCallback(
    async (ride: SyncRideInput) => {
      if (!user) return;
      const safeRideId = sanitizeId(ride.id);
      const path = `rides/${safeRideId}`;
      const rideRef = doc(db, 'rides', safeRideId);
      const status = normalizeRideStatus(ride.status);
      const estimatedTotal = Math.min(
        BLUEPRINT_LIMITS.maxEstimatedTotal,
        Math.max(0, Number(ride.estimatedTotal) || 0)
      );
      const distanceMiles = Math.min(
        BLUEPRINT_LIMITS.maxDistanceMiles,
        Math.max(0, Number(ride.distanceMiles) || 0)
      );

      try {
        const existingSnap = await getDoc(rideRef);
        if (!existingSnap.exists()) {
          await setDoc(rideRef, {
            rideRefId: safeRideId,
            riderUid: user.uid,
            pickupLabel:
              clampString(ride.pickupAddress || 'Mansfield Pickup', BLUEPRINT_LIMITS.rideLocationMaxLength) ||
              'Mansfield Pickup',
            dropoffLabel:
              clampString(ride.dropoffAddress || 'Mansfield Dropoff', BLUEPRINT_LIMITS.rideLocationMaxLength) ||
              'Mansfield Dropoff',
            status,
            paymentMethod: ride.paymentMethod === 'cash' ? 'cash' : 'card',
            estimatedTotal,
            distanceMiles,
            isVip: Boolean(ride.isVip),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          const prev = existingSnap.data() as CloudRideReceipt;
          if (prev.status !== 'completed' && prev.status !== 'cancelled') {
            await updateDoc(rideRef, {
              status,
              estimatedTotal,
              distanceMiles,
              updatedAt: serverTimestamp(),
            });
          }
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, path);
      }
    },
    [user]
  );

  const saveCloudStaffRecord = useCallback(
    async (record: SaveCloudStaffInput): Promise<boolean> => {
      if (!user || !isCloudAdminVerified) return false;
      const safeStaffId = sanitizeId(record.staffId);
      const cleanName = clampString(record.name || 'Staff Member', 120) || 'Staff Member';
      const cleanPhone = sanitizePhone(record.phone || '');
      if (cleanPhone.length < 7) return false;

      const allowedRoles = new Set(['driver', 'admin', 'co_admin']);
      const allowedClassifications = new Set(['driver_only', 'admin_only', 'driver_and_admin']);
      const allowedEmpStatuses = new Set([
        'active',
        'new_hire',
        'temp_driver',
        'suspended',
        'terminated',
        'voluntary_quit',
        'voluntary_termination',
        'rehireable_termination',
      ]);

      const role = allowedRoles.has(record.role) ? record.role : 'driver';
      const classification = allowedClassifications.has(record.classification)
        ? record.classification
        : 'driver_only';
      const employmentStatus = allowedEmpStatuses.has(record.employmentStatus)
        ? record.employmentStatus
        : 'active';
      const rawYear = Number(record.vehicleYear);
      const vehicleYear =
        Number.isFinite(rawYear) && rawYear >= 1990 && rawYear <= 2035 ? Math.round(rawYear) : 2024;

      const mutableFields = {
        name: cleanName,
        phone: cleanPhone,
        email: clampString(record.email || '', 160),
        role,
        adminTitle: clampString(record.adminTitle || '', 80),
        classification,
        isAlsoDriver: Boolean(record.isAlsoDriver),
        isBanned: Boolean(record.isBanned),
        employmentStatus,
        vehicleMake: clampString(record.vehicleMake || '', 60),
        vehicleModel: clampString(record.vehicleModel || '', 60),
        vehicleYear,
        vehicleColor: clampString(record.vehicleColor || '', 40),
        licensePlate: clampString(record.licensePlate || '', 32),
        driverLicenseNumber: clampString(record.driverLicenseNumber || '', 60),
        driverDob: clampString(record.driverDob || '', 20),
        licenseExpiry: clampString(record.licenseExpiry || '', 20),
        insuranceCompanyName: clampString(record.insuranceCompanyName || '', 100),
        insurancePolicyNumber: clampString(record.insurancePolicyNumber || '', 80),
        insuranceCoverageStart: clampString(record.insuranceCoverageStart || '', 20),
        insuranceExpiry: clampString(record.insuranceExpiry || '', 20),
        registrationExpiry: clampString(record.registrationExpiry || '', 20),
        regularRidesApproved: Boolean(record.regularRidesApproved),
        vipRidesApproved: Boolean(record.vipRidesApproved),
        vipOnly: Boolean(record.vipOnly),
        subcontractorAcknowledged: Boolean(record.subcontractorAcknowledged),
        updatedByUid: user.uid,
        updatedAt: serverTimestamp(),
      };

      const path = `staffRoster/${safeStaffId}`;
      const ref = doc(db, 'staffRoster', safeStaffId);
      try {
        const existingSnap = await getDoc(ref);
        if (existingSnap.exists()) {
          await updateDoc(ref, mutableFields);
        } else {
          await setDoc(ref, {
            staffId: safeStaffId,
            ...mutableFields,
            createdAt: serverTimestamp(),
          });
        }
        return true;
      } catch (error) {
        console.error('Failed to mirror staff record to Cloud Firestore:', path, error);
        return false;
      }
    },
    [user, isCloudAdminVerified]
  );

  const deleteCloudStaffRecord = useCallback(
    async (staffId: string): Promise<boolean> => {
      if (!user || !isCloudAdminVerified) return false;
      const safeStaffId = sanitizeId(staffId);
      const path = `staffRoster/${safeStaffId}`;
      try {
        await deleteDoc(doc(db, 'staffRoster', safeStaffId));
        return true;
      } catch (error) {
        console.error('Failed to delete staff record from Cloud Firestore:', path, error);
        return false;
      }
    },
    [user, isCloudAdminVerified]
  );

  const saveCloudRiderRecord = useCallback(
    async (record: SaveCloudRiderInput): Promise<boolean> => {
      if (!user || !isCloudAdminVerified) return false;
      const safeRiderId = sanitizeId(record.riderId);
      const cleanName = clampString(record.name || 'Rider', 120) || 'Rider';
      const cleanPhone = sanitizePhone(record.phone || '');
      if (cleanPhone.length < 7) return false;

      const rawBalance = Number(record.unpaidBalance);
      const unpaidBalance = Number.isFinite(rawBalance) ? Math.min(10000, Math.max(0, rawBalance)) : 0;

      const mutableFields: Record<string, unknown> = {
        name: cleanName,
        phone: cleanPhone,
        email: clampString(record.email || '', 160),
        homeAddress: clampString(record.homeAddress || '', 240),
        billingAddress: clampString(record.billingAddress || '', 240),
        isVip: Boolean(record.isVip),
        isBlocked: Boolean(record.isBlocked),
        isBanned: Boolean(record.isBanned),
        unpaidBalance,
        referredByName: clampString(record.referredByName || '', 120),
        updatedByUid: user.uid,
        updatedAt: serverTimestamp(),
      };

      if (typeof record.mjsddsEnabled === 'boolean') {
        mutableFields.mjsddsEnabled = record.mjsddsEnabled;
      }
      if (typeof record.mjsddsDiscountAmount === 'number' && Number.isFinite(record.mjsddsDiscountAmount)) {
        mutableFields.mjsddsDiscountAmount = Math.min(
          10000,
          Math.max(0, Math.round(record.mjsddsDiscountAmount * 100) / 100)
        );
      }
      if (typeof record.passwordHash === 'string') {
        const cleanHash = record.passwordHash.trim().slice(0, 256);
        if (/^[a-zA-Z0-9_:$+=/.\\-]*$/.test(cleanHash)) {
          mutableFields.passwordHash = cleanHash;
        }
      }
      if (typeof record.mustChangePassword === 'boolean') {
        mutableFields.mustChangePassword = record.mustChangePassword;
      }
      if (typeof record.cardLast4 === 'string') {
        const cleanLast4 = record.cardLast4.replace(/\D/g, '').slice(-4);
        mutableFields.cardLast4 = cleanLast4;
      }
      if (typeof record.cardBrand === 'string') {
        mutableFields.cardBrand = clampString(record.cardBrand, 40);
      }
      if (typeof record.cardAuthorized === 'boolean') {
        mutableFields.cardAuthorized = record.cardAuthorized;
      }
      if (typeof record.preferredDriverId === 'string') {
        const cleanPref = record.preferredDriverId.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
        mutableFields.preferredDriverId = cleanPref;
      }

      const path = `riderDirectory/${safeRiderId}`;
      const ref = doc(db, 'riderDirectory', safeRiderId);
      try {
        const existingSnap = await getDoc(ref);
        if (existingSnap.exists()) {
          await updateDoc(ref, mutableFields);
        } else {
          await setDoc(ref, {
            riderId: safeRiderId,
            ...mutableFields,
            createdAt: serverTimestamp(),
          });
        }
        return true;
      } catch (error) {
        console.error('Failed to mirror rider record to Cloud Firestore:', path, error);
        return false;
      }
    },
    [user, isCloudAdminVerified]
  );

  const deleteCloudRiderRecord = useCallback(
    async (riderId: string): Promise<boolean> => {
      if (!user || !isCloudAdminVerified) return false;
      const safeRiderId = sanitizeId(riderId);
      const path = `riderDirectory/${safeRiderId}`;
      try {
        await deleteDoc(doc(db, 'riderDirectory', safeRiderId));
        return true;
      } catch (error) {
        console.error('Failed to delete rider record from Cloud Firestore:', path, error);
        return false;
      }
    },
    [user, isCloudAdminVerified]
  );

  const saveCloudScheduledRideRecord = useCallback(
    async (record: SaveCloudScheduledRideInput): Promise<boolean> => {
      if (!user || !isCloudAdminVerified) return false;
      const safeRideId = sanitizeId(record.rideId);
      const safeRiderId = sanitizeId(record.riderId || 'rider-unknown');
      const allowedStatuses = new Set([
        'pending_admin_approval',
        'requested',
        'accepted',
        'queued',
        'arrived',
        'in_progress',
        'at_stop',
        'completed',
        'cancelled_rider',
        'cancelled_driver',
      ]);
      const clampNum = (v: unknown, min: number, max: number, fallback = 0) => {
        const n = Number(v);
        if (!Number.isFinite(n)) return fallback;
        return Math.min(max, Math.max(min, n));
      };
      const cleanOptionalId = (val: string) =>
        String(val || '')
          .trim()
          .replace(/[^a-zA-Z0-9_-]/g, '')
          .slice(0, 128);

      const mutableFields = {
        riderName: clampString(record.riderName || 'Rider', 120) || 'Rider',
        riderPhone: sanitizePhone(record.riderPhone || ''),
        isGuest: Boolean(record.isGuest),
        driverId: cleanOptionalId(record.driverId),
        driverName: clampString(record.driverName || '', 120),
        requestedDriverId: cleanOptionalId(record.requestedDriverId),
        pickupAddress: clampString(record.pickupAddress || 'Mansfield Pickup', 240) || 'Mansfield Pickup',
        pickupLat: clampNum(record.pickupLat, -90, 90, 40.7584),
        pickupLng: clampNum(record.pickupLng, -180, 180, -82.5154),
        dropoffAddress: clampString(record.dropoffAddress || 'Mansfield Dropoff', 240) || 'Mansfield Dropoff',
        dropoffLat: clampNum(record.dropoffLat, -90, 90, 40.7584),
        dropoffLng: clampNum(record.dropoffLng, -180, 180, -82.5154),
        scheduledFor: clampString(record.scheduledFor || new Date().toISOString(), 40) || new Date().toISOString(),
        scheduledAccepted: Boolean(record.scheduledAccepted),
        scheduledAcceptedAt: clampString(record.scheduledAcceptedAt || '', 40),
        scheduledDispatchLeadMinutes: clampNum(record.scheduledDispatchLeadMinutes, 0, 180, 30),
        status: allowedStatuses.has(record.status) ? record.status : 'requested',
        paymentMethod: record.paymentMethod === 'cash' ? 'cash' : 'card',
        distanceMiles: clampNum(record.distanceMiles, 0, 2000, 0),
        durationMinutes: clampNum(record.durationMinutes, 0, 2000, 0),
        pickupDistanceFromMansfield: clampNum(record.pickupDistanceFromMansfield, 0, 2000, 0),
        dropoffDistanceFromMansfield: clampNum(record.dropoffDistanceFromMansfield, 0, 2000, 0),
        baseMileageFee: clampNum(record.baseMileageFee, 0, 10000, 0),
        baseTimeFee: clampNum(record.baseTimeFee, 0, 10000, 0),
        pickupZoneFee: clampNum(record.pickupZoneFee, 0, 1000, 0),
        dropoffZoneFee: clampNum(record.dropoffZoneFee, 0, 1000, 0),
        needsCarSeat: Boolean(record.needsCarSeat),
        carSeatFee: clampNum(record.carSeatFee, 0, 500, 0),
        outOfRangeFee: clampNum(record.outOfRangeFee, 0, 1000, 0),
        bookingFee: clampNum(record.bookingFee, 0, 100, 0),
        discountType: clampString(record.discountType || '', 32),
        discountAmount: clampNum(record.discountAmount, 0, 10000, 0),
        tipAmount: clampNum(record.tipAmount, 0, 10000, 0),
        totalFare: clampNum(record.totalFare, 0, 10000, 0),
        driverShare: clampNum(record.driverShare, 0, 10000, 0),
        companyShare: clampNum(record.companyShare, 0, 10000, 0),
        receiptNumber: clampString(record.receiptNumber || '', 64),
        businessDate: clampString(record.businessDate || '', 20),
        bookedAt: clampString(record.bookedAt || new Date().toISOString(), 40),
        updatedByUid: user.uid,
        updatedAt: serverTimestamp(),
      };

      const fullCreateDoc = {
        rideId: safeRideId,
        riderId: safeRiderId,
        ...mutableFields,
        createdAt: serverTimestamp(),
      };

      const expectedKeys = new Set([
        'rideId',
        'riderId',
        'createdAt',
        ...Object.keys(mutableFields),
      ]);

      const path = `scheduledRides/${safeRideId}`;
      const ref = doc(db, 'scheduledRides', safeRideId);

      const isPermissionDeniedError = (err: unknown): boolean => {
        const code =
          typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code?: unknown }).code || '')
            : '';
        const msg = err instanceof Error ? err.message : String(err);
        return code.includes('permission-denied') || msg.includes('Missing or insufficient permissions');
      };

      const isFirestoreTimestampValue = (val: unknown): boolean => {
        if (!val || typeof val !== 'object') return false;
        const candidate = val as { seconds?: unknown; toMillis?: unknown };
        return typeof candidate.seconds === 'number' || typeof candidate.toMillis === 'function';
      };

      const upsertAtomically = async (): Promise<'ok' | 'needs_recreate'> => {
        return runTransaction(db, async (tx) => {
          const existingSnap = await tx.get(ref);
          if (!existingSnap.exists()) {
            tx.set(ref, fullCreateDoc);
            return 'ok';
          }

          const existingData = existingSnap.data() as Record<string, unknown>;
          const existingKeys = Object.keys(existingData);
          const hasOnlyExpectedKeys = existingKeys.every((k) => expectedKeys.has(k));
          const hasAllExpectedKeys = Array.from(expectedKeys).every((k) => k in existingData);
          const hasValidImmutableFields =
            existingData.rideId === safeRideId &&
            existingData.riderId === safeRiderId &&
            isFirestoreTimestampValue(existingData.createdAt);

          // Skip redundant write if Firestore already matches all synced fields
          if (
            hasOnlyExpectedKeys &&
            hasAllExpectedKeys &&
            hasValidImmutableFields &&
            existingData.status === mutableFields.status &&
            existingData.driverId === mutableFields.driverId &&
            existingData.driverName === mutableFields.driverName &&
            existingData.requestedDriverId === mutableFields.requestedDriverId &&
            existingData.pickupAddress === mutableFields.pickupAddress &&
            existingData.dropoffAddress === mutableFields.dropoffAddress &&
            existingData.scheduledFor === mutableFields.scheduledFor &&
            Boolean(existingData.scheduledAccepted) === mutableFields.scheduledAccepted &&
            existingData.scheduledAcceptedAt === mutableFields.scheduledAcceptedAt &&
            Boolean(existingData.needsCarSeat) === mutableFields.needsCarSeat &&
            Number(existingData.totalFare ?? 0) === mutableFields.totalFare &&
            Number(existingData.driverShare ?? 0) === mutableFields.driverShare &&
            Number(existingData.companyShare ?? 0) === mutableFields.companyShare &&
            existingData.businessDate === mutableFields.businessDate
          ) {
            return 'ok';
          }

          if (hasOnlyExpectedKeys && hasValidImmutableFields) {
            tx.update(ref, mutableFields);
            return 'ok';
          }

          return 'needs_recreate';
        });
      };

      const executeWrite = async (): Promise<boolean> => {
        // Re-check live Firebase Auth state before executing queued write
        const liveUser = auth.currentUser;
        if (
          !liveUser ||
          liveUser.uid !== user.uid ||
          !liveUser.emailVerified ||
          liveUser.email?.toLowerCase() !== 'jshardy72@outlook.com'
        ) {
          return false;
        }
        try {
          const outcome = await upsertAtomically();
          if (outcome === 'needs_recreate') {
            await deleteDoc(ref);
            await upsertAtomically();
          }
          return true;
        } catch (error) {
          if (isPermissionDeniedError(error)) {
            // Legacy/mismatched existing doc or concurrent recreate across tabs:
            // cleanly delete and retry once via atomic transaction.
            try {
              const refreshedUser = auth.currentUser;
              if (refreshedUser) {
                await refreshedUser.getIdToken(false);
              }
              await deleteDoc(ref).catch(() => undefined);
              const retryOutcome = await upsertAtomically();
              if (retryOutcome === 'needs_recreate') {
                await deleteDoc(ref);
                await upsertAtomically();
              }
              return true;
            } catch (retryError) {
              console.error('Failed to mirror scheduled ride to Cloud Firestore:', path, retryError);
              return false;
            }
          }
          console.error('Failed to mirror scheduled ride to Cloud Firestore:', path, error);
          return false;
        }
      };

      // Serialize concurrent writes to the same scheduledRides/{rideId} document so two callers
      // never race on deleteDoc + setDoc (which otherwise triggers an immutable createdAt denial).
      const previousWrite = scheduledRideWriteQueueRef.current.get(safeRideId);
      const nextWrite = (previousWrite ? previousWrite.catch(() => false) : Promise.resolve(true))
        .then(() => executeWrite());
      scheduledRideWriteQueueRef.current.set(safeRideId, nextWrite);
      try {
        return await nextWrite;
      } finally {
        if (scheduledRideWriteQueueRef.current.get(safeRideId) === nextWrite) {
          scheduledRideWriteQueueRef.current.delete(safeRideId);
        }
      }
    },
    [user, isCloudAdminVerified]
  );

  const deleteCloudScheduledRideRecord = useCallback(
    async (rideId: string): Promise<boolean> => {
      if (!user || !isCloudAdminVerified) return false;
      const safeRideId = sanitizeId(rideId);
      const path = `scheduledRides/${safeRideId}`;
      try {
        await deleteDoc(doc(db, 'scheduledRides', safeRideId));
        return true;
      } catch (error) {
        console.error('Failed to delete scheduled ride record from Cloud Firestore:', path, error);
        return false;
      }
    },
    [user, isCloudAdminVerified]
  );

  const saveCloudDeletedAccountTombstone = useCallback(
    async (record: SaveCloudDeletedAccountInput): Promise<boolean> => {
      if (!user || !isCloudAdminVerified) return false;
      const safeAccountId = sanitizeId(record.accountId);
      const accountType: 'rider' | 'staff' = record.accountType === 'staff' ? 'staff' : 'rider';
      const tombstoneId = sanitizeId(`${accountType}_${safeAccountId}`);
      const rawDigits = String(record.phoneDigits ?? record.phone ?? '').replace(/\D/g, '');
      const normalizedDigits =
        rawDigits.length === 11 && rawDigits.startsWith('1') ? rawDigits.slice(1) : rawDigits.slice(-10);
      const phoneDigits = normalizedDigits.slice(0, 20);
      const mutableFields = {
        phoneDigits,
        name: clampString(record.name || '', 120),
        deletedBy: clampString(record.deletedBy || 'Admin', 120),
        updatedByUid: user.uid,
        updatedAt: serverTimestamp(),
      };
      const path = `deletedAccounts/${tombstoneId}`;
      const ref = doc(db, 'deletedAccounts', tombstoneId);
      try {
        const existingSnap = await getDoc(ref);
        if (existingSnap.exists()) {
          const prev = existingSnap.data() as Record<string, unknown>;
          if (
            prev.phoneDigits === mutableFields.phoneDigits &&
            prev.name === mutableFields.name
          ) {
            return true;
          }
          await updateDoc(ref, mutableFields);
        } else {
          await setDoc(ref, {
            tombstoneId,
            accountId: safeAccountId,
            accountType,
            ...mutableFields,
            createdAt: serverTimestamp(),
          });
        }
        return true;
      } catch (error) {
        console.error('Failed to mirror deleted account tombstone to Cloud Firestore:', path, error);
        return false;
      }
    },
    [user, isCloudAdminVerified]
  );

  const saveCloudRideLedgerRecord = useCallback(
    async (record: SaveCloudRideLedgerInput): Promise<boolean> => {
      if (!user || !isCloudAdminVerified) return false;
      const safeRideId = sanitizeId(record.rideId);
      const safeRiderId = sanitizeId(record.riderId || 'rider-unknown');
      const allowedStatuses = new Set([
        'pending_admin_approval',
        'requested',
        'accepted',
        'queued',
        'arrived',
        'in_progress',
        'at_stop',
        'completed',
        'cancelled_rider',
        'cancelled_driver',
      ]);
      const clampNum = (v: unknown, min: number, max: number, fallback = 0) => {
        const n = Number(v);
        if (!Number.isFinite(n)) return fallback;
        return Math.min(max, Math.max(min, n));
      };
      const cleanOptionalId = (val: string) =>
        String(val || '')
          .trim()
          .replace(/[^a-zA-Z0-9_-]/g, '')
          .slice(0, 128);

      const cleanSquareId = cleanOptionalId(record.squarePaymentId || '');
      const cleanPaymentMethod: 'card' | 'cash' = record.paymentMethod === 'cash' ? 'cash' : 'card';
      const cleanPaymentProvider: 'card' | 'cash' | 'square' =
        record.paymentProvider === 'square' || Boolean(cleanSquareId)
          ? 'square'
          : cleanPaymentMethod === 'cash'
            ? 'cash'
            : 'card';

      const mutableFields = {
        riderName: clampString(record.riderName || 'Rider', 120) || 'Rider',
        riderPhone: sanitizePhone(record.riderPhone || ''),
        isGuest: Boolean(record.isGuest),
        isScheduled: Boolean(record.isScheduled),
        scheduledFor: clampString(record.scheduledFor || '', 40),
        driverId: cleanOptionalId(record.driverId || ''),
        driverName: clampString(record.driverName || '', 120),
        pickupAddress: clampString(record.pickupAddress || 'Mansfield Pickup', 240) || 'Mansfield Pickup',
        pickupLat: clampNum(record.pickupLat, -90, 90, 40.7584),
        pickupLng: clampNum(record.pickupLng, -180, 180, -82.5154),
        dropoffAddress: clampString(record.dropoffAddress || 'Mansfield Dropoff', 240) || 'Mansfield Dropoff',
        dropoffLat: clampNum(record.dropoffLat, -90, 90, 40.7584),
        dropoffLng: clampNum(record.dropoffLng, -180, 180, -82.5154),
        status: allowedStatuses.has(record.status) ? record.status : 'requested',
        paymentMethod: cleanPaymentMethod,
        paymentProvider: cleanPaymentProvider,
        cardLast4: String(record.cardLast4 || '').replace(/\D/g, '').slice(-4),
        cardBrand: clampString(record.cardBrand || '', 40),
        squarePaymentId: cleanSquareId,
        squareReceiptUrl: clampString(record.squareReceiptUrl || '', 500),
        distanceMiles: clampNum(record.distanceMiles, 0, 2000, 0),
        durationMinutes: clampNum(record.durationMinutes, 0, 2000, 0),
        discountType: clampString(record.discountType || '', 32),
        discountAmount: clampNum(record.discountAmount, 0, 10000, 0),
        tipAmount: clampNum(record.tipAmount, 0, 10000, 0),
        totalFare: clampNum(record.totalFare, 0, 10000, 0),
        driverShare: clampNum(record.driverShare, 0, 10000, 0),
        companyShare: clampNum(record.companyShare, 0, 10000, 0),
        refundAmount: clampNum(record.refundAmount, 0, 10000, 0),
        receiptNumber: clampString(record.receiptNumber || '', 64),
        businessDate: clampString(record.businessDate || '', 20),
        bookedAt: clampString(record.bookedAt || new Date().toISOString(), 40),
        completedAt: clampString(record.completedAt || '', 40),
        updatedByUid: user.uid,
        updatedAt: serverTimestamp(),
      };

      const fullCreateDoc = {
        rideId: safeRideId,
        riderId: safeRiderId,
        ...mutableFields,
        createdAt: serverTimestamp(),
      };

      const path = `rideLedger/${safeRideId}`;
      const ref = doc(db, 'rideLedger', safeRideId);

      const expectedLedgerKeys = new Set([
        'rideId',
        'riderId',
        'createdAt',
        ...Object.keys(mutableFields),
      ]);

      const isPermissionDeniedError = (err: unknown): boolean => {
        const code =
          typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code?: unknown }).code || '')
            : '';
        const msg = err instanceof Error ? err.message : String(err);
        return code.includes('permission-denied') || msg.includes('Missing or insufficient permissions');
      };

      const isFirestoreTimestampValue = (val: unknown): boolean => {
        if (!val || typeof val !== 'object') return false;
        const candidate = val as { seconds?: unknown; toMillis?: unknown };
        return typeof candidate.seconds === 'number' || typeof candidate.toMillis === 'function';
      };

      const upsertLedgerAtomically = async (): Promise<'ok' | 'needs_recreate'> => {
        return runTransaction(db, async (tx) => {
          const existingSnap = await tx.get(ref);
          if (!existingSnap.exists()) {
            tx.set(ref, fullCreateDoc);
            return 'ok';
          }
          const prev = existingSnap.data() as Record<string, unknown>;
          const prevKeys = Object.keys(prev);
          const hasOnlyExpectedKeys = prevKeys.every((k) => expectedLedgerKeys.has(k));
          const hasAllExpectedKeys = Array.from(expectedLedgerKeys).every((k) => k in prev);
          const hasValidImmutableFields =
            prev.rideId === safeRideId &&
            prev.riderId === safeRiderId &&
            isFirestoreTimestampValue(prev.createdAt);

          if (
            hasOnlyExpectedKeys &&
            hasAllExpectedKeys &&
            hasValidImmutableFields &&
            prev.status === mutableFields.status &&
            prev.driverId === mutableFields.driverId &&
            prev.driverName === mutableFields.driverName &&
            prev.pickupAddress === mutableFields.pickupAddress &&
            prev.dropoffAddress === mutableFields.dropoffAddress &&
            prev.scheduledFor === mutableFields.scheduledFor &&
            Number(prev.totalFare ?? 0) === mutableFields.totalFare &&
            Number(prev.tipAmount ?? 0) === mutableFields.tipAmount &&
            Number(prev.refundAmount ?? 0) === mutableFields.refundAmount &&
            prev.squarePaymentId === mutableFields.squarePaymentId &&
            prev.completedAt === mutableFields.completedAt
          ) {
            return 'ok';
          }
          if (hasOnlyExpectedKeys && hasValidImmutableFields) {
            tx.update(ref, mutableFields);
            return 'ok';
          }
          return 'needs_recreate';
        });
      };

      const executeWrite = async (): Promise<boolean> => {
        const liveUser = auth.currentUser;
        if (
          !liveUser ||
          liveUser.uid !== user.uid ||
          !liveUser.emailVerified ||
          liveUser.email?.toLowerCase() !== 'jshardy72@outlook.com'
        ) {
          return false;
        }
        try {
          const outcome = await upsertLedgerAtomically();
          if (outcome === 'needs_recreate') {
            await deleteDoc(ref);
            await upsertLedgerAtomically();
          }
          return true;
        } catch (error) {
          if (isPermissionDeniedError(error)) {
            try {
              const refreshedUser = auth.currentUser;
              if (refreshedUser) {
                await refreshedUser.getIdToken(false);
              }
              await deleteDoc(ref).catch(() => undefined);
              const retryOutcome = await upsertLedgerAtomically();
              if (retryOutcome === 'needs_recreate') {
                await deleteDoc(ref);
                await upsertLedgerAtomically();
              }
              return true;
            } catch (retryError) {
              console.error('Failed to mirror ride ledger record to Cloud Firestore:', path, retryError);
              return false;
            }
          }
          console.error('Failed to mirror ride ledger record to Cloud Firestore:', path, error);
          return false;
        }
      };

      const prevWrite = rideLedgerWriteQueueRef.current.get(safeRideId);
      const nextWrite = (prevWrite ? prevWrite.catch(() => false) : Promise.resolve(true)).then(() =>
        executeWrite()
      );
      rideLedgerWriteQueueRef.current.set(safeRideId, nextWrite);
      try {
        return await nextWrite;
      } finally {
        if (rideLedgerWriteQueueRef.current.get(safeRideId) === nextWrite) {
          rideLedgerWriteQueueRef.current.delete(safeRideId);
        }
      }
    },
    [user, isCloudAdminVerified]
  );

  const deleteCloudRideLedgerRecord = useCallback(
    async (rideId: string): Promise<boolean> => {
      if (!user || !isCloudAdminVerified) return false;
      const safeRideId = rideId.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128);
      if (!safeRideId) return false;
      const path = `rideLedger/${safeRideId}`;
      try {
        await deleteDoc(doc(db, 'rideLedger', safeRideId));
        return true;
      } catch (error) {
        console.error('Failed to delete ride ledger record from Cloud Firestore:', path, error);
        return false;
      }
    },
    [user, isCloudAdminVerified]
  );

  return (
    <FirebaseContext.Provider
      value={{
        user,
        authReady,
        authBusy,
        authError,
        isCloudAdminVerified,
        profile,
        privateInfo,
        savedPlaces,
        cloudRides,
        cloudStaffRoster,
        cloudStaffLoaded,
        cloudRiderDirectory,
        cloudRidersLoaded,
        cloudScheduledRides,
        cloudScheduledRidesLoaded,
        cloudDeletedAccounts,
        cloudDeletedAccountsLoaded,
        cloudRideLedger,
        cloudRideLedgerLoaded,
        signInWithGoogle,
        signOutFirebase,
        updateWorkspaceRole,
        savePrivateInfo,
        addSavedPlace,
        removeSavedPlace,
        syncRideReceipt,
        saveCloudStaffRecord,
        deleteCloudStaffRecord,
        saveCloudRiderRecord,
        deleteCloudRiderRecord,
        saveCloudScheduledRideRecord,
        deleteCloudScheduledRideRecord,
        saveCloudDeletedAccountTombstone,
        saveCloudRideLedgerRecord,
        deleteCloudRideLedgerRecord,
      }}
    >
      {children}
    </FirebaseContext.Provider>
  );
}

export function useFirebase(): FirebaseContextValue {
  const ctx = useContext(FirebaseContext);
  if (!ctx) {
    throw new Error('useFirebase must be used inside FirebaseProvider');
  }
  return ctx;
}
