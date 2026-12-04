import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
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
}

export type SaveCloudStaffInput = Omit<CloudStaffRosterRecord, 'updatedByUid' | 'createdAt' | 'updatedAt'>;

export interface CloudRiderDirectoryRecord {
  riderId: string;
  name: string;
  phone: string;
  email: string;
  homeAddress: string;
  billingAddress: string;
  isVip: boolean;
  isBlocked: boolean;
  isBanned: boolean;
  unpaidBalance: number;
  referredByName: string;
  updatedByUid: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export type SaveCloudRiderInput = Omit<CloudRiderDirectoryRecord, 'updatedByUid' | 'createdAt' | 'updatedAt'>;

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
    if (isCloudAdminVerified) {
      const staffPath = 'staffRoster';
      unsubStaff = onSnapshot(
        collection(db, 'staffRoster'),
        (snap) => {
          const next: CloudStaffRosterRecord[] = snap.docs.map((d) => ({
            ...(d.data() as CloudStaffRosterRecord),
            staffId: d.id,
          }));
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
        collection(db, 'riderDirectory'),
        (snap) => {
          const next: CloudRiderDirectoryRecord[] = snap.docs.map((d) => ({
            ...(d.data() as CloudRiderDirectoryRecord),
            riderId: d.id,
          }));
          setCloudRiderDirectory(next);
          setCloudRidersLoaded(true);
        },
        (error) => {
          setCloudRidersLoaded(true);
          handleFirestoreError(error, OperationType.LIST, ridersPath);
        }
      );
    } else {
      setCloudStaffRoster([]);
      setCloudStaffLoaded(false);
      setCloudRiderDirectory([]);
      setCloudRidersLoaded(false);
    }

    return () => {
      unsubProfile();
      unsubPrivate();
      unsubPlaces();
      unsubRides();
      if (unsubStaff) unsubStaff();
      if (unsubRiders) unsubRiders();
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

      const mutableFields = {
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
