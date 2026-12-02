export interface GeocodedLocation {
  formattedAddress: string;
  streetAddress: string;
  postalCode: string;
  lat: number;
  lng: number;
  placeId: string | null;
  source: 'google_maps' | 'zip_street_locator' | 'phone_gps';
  distanceFromMansfieldMiles: number;
  isOutOfRange: boolean;
}

export interface PhoneGpsReading {
  lat: number;
  lng: number;
  accuracyMeters: number;
  timestamp: number;
}

export function formatGeolocationError(err: GeolocationPositionError | Error | unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = (err as GeolocationPositionError).code;
    if (code === 1) {
      return 'Location permission denied. Allow Location Access in your phone or browser settings to use GPS.';
    }
    if (code === 2) {
      return 'GPS position unavailable right now. Ensure your phone Location / GPS service is turned ON.';
    }
    if (code === 3) {
      return 'GPS request timed out. Move to an open signal area and tap Use Phone GPS again.';
    }
  }
  return err instanceof Error ? err.message : 'Unable to access device GPS location.';
}

/**
 * Requests a one-shot high-accuracy GPS reading directly from the user's phone/device.
 * Always triggered by explicit user interaction (revocable consent).
 */
export function getPhoneGpsPosition(): Promise<PhoneGpsReading> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      reject(new Error('This device or browser does not support GPS geolocation.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          accuracyMeters: Math.round(pos.coords.accuracy || 0),
          timestamp: pos.timestamp || Date.now(),
        });
      },
      (err) => reject(new Error(formatGeolocationError(err))),
      {
        enableHighAccuracy: true,
        timeout: 12000,
        maximumAge: 5000,
      }
    );
  });
}

export interface AddressSuggestion {
  id: string;
  label: string;
  formattedAddress: string;
  businessName: string | null;
  streetAddress: string;
  city: string;
  state: string;
  postalCode: string;
  lat: number;
  lng: number;
  distanceFromMansfieldMiles: number;
  source: 'free_osm_locator' | 'free_photon_locator' | 'zip_street_locator' | 'preset';
}

/**
 * Fetches free address, business name, and ZIP code autocomplete suggestions
 * biased around Mansfield, OH ($0 cost, no API key required).
 */
export async function autocompleteAddress(
  query: string,
  signal?: AbortSignal
): Promise<AddressSuggestion[]> {
  const q = query.trim();
  if (q.length < 3) return [];
  const params = new URLSearchParams({ q });
  const res = await fetch(`/api/maps/autocomplete?${params.toString()}`, { signal });
  if (!res.ok) return [];
  const data = (await res.json()) as { ok?: boolean; suggestions?: AddressSuggestion[] };
  return Array.isArray(data.suggestions) ? data.suggestions : [];
}

/**
 * Locates any street address, business name, and/or ZIP code via the free server-side locator.
 */
export async function geocodeStreetAndZip(
  addressOrStreet: string,
  zip?: string
): Promise<GeocodedLocation> {
  const params = new URLSearchParams();
  if (addressOrStreet.trim()) params.set('address', addressOrStreet.trim());
  if (zip && zip.trim()) params.set('zip', zip.trim());
  const res = await fetch(`/api/maps/geocode?${params.toString()}`);
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Could not locate that address or business location.');
  }
  return data as GeocodedLocation;
}

/**
 * Converts live phone GPS latitude/longitude into a formatted street address & ZIP code via the free server-side locator.
 */
export async function reverseGeocodeCoords(
  lat: number,
  lng: number
): Promise<GeocodedLocation> {
  const params = new URLSearchParams({
    lat: String(lat),
    lng: String(lng),
  });
  const res = await fetch(`/api/maps/reverse-geocode?${params.toString()}`);
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Could not look up street address for GPS location.');
  }
  return data as GeocodedLocation;
}

