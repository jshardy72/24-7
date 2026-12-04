import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  LogIn,
  LogOut,
  MapPin,
  Plus,
  Receipt,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useFirebase } from '../contexts/FirebaseContext';
import type { RideRecord } from '../shared/types';
import { BLUEPRINT_LIMITS } from '../firebase';

interface FirebaseCloudModalProps {
  open: boolean;
  onClose: () => void;
  recentLocalRides: RideRecord[];
}

export function FirebaseCloudModal({
  open,
  onClose,
  recentLocalRides,
}: FirebaseCloudModalProps) {
  const {
    user,
    authReady,
    authBusy,
    authError,
    profile,
    privateInfo,
    savedPlaces,
    cloudRides,
    signInWithGoogle,
    signOutFirebase,
    updateWorkspaceRole,
    savePrivateInfo,
    addSavedPlace,
    removeSavedPlace,
    syncRideReceipt,
  } = useFirebase();

  const [phone, setPhone] = useState('');
  const [homeAddress, setHomeAddress] = useState('');
  const [placeLabel, setPlaceLabel] = useState('');
  const [placeAddress, setPlaceAddress] = useState('');
  const [placeCategory, setPlaceCategory] = useState<'home' | 'work' | 'medical' | 'other'>('home');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (privateInfo) {
      setPhone(privateInfo.phone || '');
      setHomeAddress(privateInfo.homeAddress || '');
    }
  }, [privateInfo]);

  if (!open) return null;

  const handleSavePrivate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      await savePrivateInfo({ phone, homeAddress });
      setFeedback({ type: 'success', text: 'Private contact details saved to Firestore.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to save contact details.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleAddPlace = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      await addSavedPlace({ label: placeLabel, address: placeAddress, category: placeCategory });
      setPlaceLabel('');
      setPlaceAddress('');
      setFeedback({ type: 'success', text: 'Saved address synced to your cloud account.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to add saved place.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSyncRide = async (ride: RideRecord) => {
    setSaving(true);
    setFeedback(null);
    try {
      await syncRideReceipt({
        id: ride.id,
        pickupAddress: ride.pickupAddress || 'Mansfield Pickup',
        dropoffAddress: ride.dropoffAddress || 'Mansfield Dropoff',
        status: ride.status,
        paymentMethod: ride.paymentMethod === 'cash' ? 'cash' : 'card',
        estimatedTotal: ride.totalFare ?? 0,
        distanceMiles: ride.distanceMiles ?? 0,
        isVip: Boolean(ride.isVipRide || ride.discountType),
      });
      setFeedback({ type: 'success', text: `Ride ${ride.id} backed up to Cloud Receipts.` });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to sync ride receipt.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4">
      <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200 bg-white px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-700 text-white">
              <Cloud className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-slate-900">
                24/7 Rides Cloud Account
              </h2>
              <p className="text-xs text-slate-500">
                Firebase Authentication &amp; Firestore Sync
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Cloud Account"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {authError && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-800">
              {authError}
            </div>
          )}

          {feedback && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs font-semibold flex items-center gap-2 ${
                feedback.type === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-red-200 bg-red-50 text-red-800'
              }`}
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{feedback.text}</span>
            </div>
          )}

          {!authReady ? (
            <div className="h-24 animate-pulse rounded-xl bg-slate-100" />
          ) : !user ? (
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-6 text-center space-y-4">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-100 text-blue-700">
                <ShieldCheck className="h-6 w-6" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-extrabold text-slate-900">
                  Sign in with Google to Sync Your Account
                </h3>
                <p className="text-xs text-slate-600 max-w-md mx-auto">
                  Keep your Mansfield favorite pickup spots, private contact info, and ride receipts
                  securely synced across your phone and desktop with Firebase.
                </p>
              </div>
              <button
                type="button"
                disabled={authBusy}
                onClick={() => void signInWithGoogle()}
                className="inline-flex items-center gap-2 rounded-xl bg-blue-700 px-5 py-2.5 text-sm font-bold text-white hover:bg-blue-800 disabled:opacity-60 cursor-pointer"
              >
                <LogIn className="h-4 w-4" />
                <span>{authBusy ? 'Signing in...' : 'Sign in with Google'}</span>
              </button>
            </div>
          ) : (
            <>
              {/* Signed-In Account Header */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex items-center gap-3">
                  {user.photoURL ? (
                    <img
                      src={user.photoURL}
                      alt={profile?.displayName || 'Profile'}
                      referrerPolicy="no-referrer"
                      className="h-11 w-11 rounded-full border border-slate-200 object-cover"
                    />
                  ) : (
                    <div className="flex h-11 w-11 items-center justify-center rounded-full bg-blue-700 text-sm font-extrabold text-white">
                      {(profile?.displayName || user.email || 'U').slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <div>
                    <p className="text-sm font-extrabold text-slate-900">
                      {profile?.displayName || user.displayName || '24/7 Rides Member'}
                    </p>
                    <p className="text-xs text-slate-600">{privateInfo?.email || user.email}</p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <select
                    aria-label="Default Cloud Workspace"
                    value={profile?.workspaceRole || 'rider'}
                    onChange={(e) => {
                      const val = e.target.value === 'driver' ? 'driver' : 'rider';
                      void updateWorkspaceRole(val);
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700"
                  >
                    <option value="rider">Rider Profile</option>
                    <option value="driver">Driver Profile</option>
                  </select>
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={() => void signOutFirebase()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Sign Out</span>
                  </button>
                </div>
              </div>

              {/* Isolated Private PII Contact Details */}
              <form
                onSubmit={handleSavePrivate}
                className="rounded-2xl border border-slate-200 p-4 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                    Private Contact Info (Owner-Only Subcollection)
                  </h3>
                  <span className="text-[11px] font-semibold text-emerald-700">Encrypted &amp; Isolated</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Phone Number
                    </label>
                    <input
                      type="tel"
                      inputMode="tel"
                      value={phone}
                      maxLength={BLUEPRINT_LIMITS.phoneMaxLength}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="4195550199 (no dashes needed)"
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Default Home Pickup Address
                    </label>
                    <input
                      type="text"
                      value={homeAddress}
                      maxLength={BLUEPRINT_LIMITS.homeAddressMaxLength}
                      onChange={(e) => setHomeAddress(e.target.value)}
                      placeholder="30 N Diamond St, Mansfield, OH 44902"
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={saving}
                    className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
                  >
                    Save Private Details
                  </button>
                </div>
              </form>

              {/* Saved Places (Cloud-Synced) */}
              <div className="rounded-2xl border border-slate-200 p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <MapPin className="h-4 w-4 text-blue-700" />
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                    Cloud Saved Addresses ({savedPlaces.length})
                  </h3>
                </div>

                {savedPlaces.length > 0 && (
                  <div className="space-y-2">
                    {savedPlaces.map((place) => (
                      <div
                        key={place.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-extrabold text-slate-900">
                              {place.label}
                            </span>
                            <span className="text-[10px] font-bold uppercase tracking-wide text-blue-700">
                              {place.category}
                            </span>
                          </div>
                          <p className="text-xs text-slate-600 truncate">{place.address}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void removeSavedPlace(place.id)}
                          aria-label={`Delete ${place.label}`}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <form onSubmit={handleAddPlace} className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-1">
                  <input
                    type="text"
                    required
                    value={placeLabel}
                    maxLength={BLUEPRINT_LIMITS.placeLabelMaxLength}
                    onChange={(e) => setPlaceLabel(e.target.value)}
                    placeholder="Label (e.g. Clinic)"
                    className="sm:col-span-3 rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                  <input
                    type="text"
                    required
                    minLength={BLUEPRINT_LIMITS.placeAddressMinLength}
                    maxLength={BLUEPRINT_LIMITS.placeAddressMaxLength}
                    value={placeAddress}
                    onChange={(e) => setPlaceAddress(e.target.value)}
                    placeholder="Street address in Mansfield, OH"
                    className="sm:col-span-5 rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                  <select
                    aria-label="Place category"
                    value={placeCategory}
                    onChange={(e) =>
                      setPlaceCategory(e.target.value as 'home' | 'work' | 'medical' | 'other')
                    }
                    className="sm:col-span-2 rounded-xl border border-slate-300 bg-white px-2 py-2 text-xs font-semibold text-slate-700"
                  >
                    <option value="home">Home</option>
                    <option value="work">Work</option>
                    <option value="medical">Medical</option>
                    <option value="other">Other</option>
                  </select>
                  <button
                    type="submit"
                    disabled={saving}
                    className="sm:col-span-2 inline-flex items-center justify-center gap-1 rounded-xl bg-blue-700 px-3 py-2 text-xs font-bold text-white hover:bg-blue-800 disabled:opacity-60 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Save</span>
                  </button>
                </form>
              </div>

              {/* Cloud Ride Receipts */}
              <div className="rounded-2xl border border-slate-200 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Receipt className="h-4 w-4 text-blue-700" />
                    <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                      Cloud Ride Receipts ({cloudRides.length})
                    </h3>
                  </div>
                </div>

                {cloudRides.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No ride receipts synced to your cloud account yet. Back up any recent trip below.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {cloudRides.slice(0, 5).map((r) => (
                      <div
                        key={r.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-bold text-slate-900 truncate">
                            {r.pickupLabel} → {r.dropoffLabel}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {r.distanceMiles.toFixed(1)} mi · {r.paymentMethod.toUpperCase()} ·{' '}
                            {r.status.replace(/_/g, ' ')}
                            {r.isVip ? ' · VIP' : ''}
                          </p>
                        </div>
                        <span className="font-extrabold text-slate-900 shrink-0">
                          ${r.estimatedTotal.toFixed(2)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {recentLocalRides.length > 0 && (
                  <div className="pt-2 border-t border-slate-100 space-y-1.5">
                    <p className="text-[11px] font-bold text-slate-500">
                      Back up a recent dispatch trip to Firestore:
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {recentLocalRides.slice(0, 3).map((ride) => (
                        <button
                          key={ride.id}
                          type="button"
                          disabled={saving}
                          onClick={() => void handleSyncRide(ride)}
                          className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-[11px] font-bold text-blue-800 hover:bg-blue-100 disabled:opacity-60 cursor-pointer"
                        >
                          Sync {ride.id} (${(ride.totalFare ?? 0).toFixed(2)})
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
