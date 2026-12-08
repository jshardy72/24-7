import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { AlertTriangle, Lock, RefreshCw } from 'lucide-react';
import type { SquarePublicConfig } from '../shared/types';

export interface SquareTokenizeResult {
  sourceId: string;
  cardBrand: string | null;
  cardLast4: string | null;
  expMonth: string | null;
  expYear: string | null;
}

export interface SquareCardFormHandle {
  tokenize: () => Promise<SquareTokenizeResult>;
  reset: () => Promise<void>;
}

interface SquareCardFormProps {
  config: SquarePublicConfig;
  postalCode?: string;
  disabled?: boolean;
  compact?: boolean;
  onReadyChange?: (ready: boolean) => void;
}

interface SquareCardDetails {
  brand?: string;
  last4?: string;
  expMonth?: number | string;
  expYear?: number | string;
}

interface SquareTokenizeResponse {
  status: string;
  token?: string;
  details?: {
    card?: SquareCardDetails;
  };
  errors?: Array<{ message?: string; field?: string }>;
}

interface SquareCardInstance {
  attach: (selectorOrElement: string | HTMLElement) => Promise<void>;
  destroy: () => Promise<void>;
  tokenize: () => Promise<SquareTokenizeResponse>;
}

interface SquarePaymentsInstance {
  card: (options?: Record<string, unknown>) => Promise<SquareCardInstance>;
}

interface SquareWindowGlobal {
  Square?: {
    payments: (applicationId: string, locationId: string) => SquarePaymentsInstance;
  };
}

const ALLOWED_SQUARE_SDK_URLS = new Set<string>([
  'https://web.squarecdn.com/v1/square.js',
]);

let loadedSdkUrl: string | null = null;
let sdkLoadPromise: Promise<void> | null = null;

function loadSquareWebPaymentsSdk(sdkUrl: string): Promise<void> {
  if (!ALLOWED_SQUARE_SDK_URLS.has(sdkUrl)) {
    return Promise.reject(new Error('Invalid Square Web Payments SDK URL.'));
  }

  const win = window as unknown as SquareWindowGlobal;
  if (win.Square && loadedSdkUrl === sdkUrl) {
    return Promise.resolve();
  }

  if (sdkLoadPromise && loadedSdkUrl === sdkUrl) {
    return sdkLoadPromise;
  }

  loadedSdkUrl = sdkUrl;
  sdkLoadPromise = new Promise<void>((resolve, reject) => {
    // Remove any previous Square SDK script tag if URL changed
    const existingScripts = document.querySelectorAll('script[data-square-web-sdk="true"]');
    existingScripts.forEach((el) => {
      if (el.getAttribute('src') !== sdkUrl) {
        el.remove();
      }
    });

    const existingSame = document.querySelector(
      `script[data-square-web-sdk="true"][src="${sdkUrl}"]`
    ) as HTMLScriptElement | null;
    if (existingSame && win.Square) {
      resolve();
      return;
    }

    const script = existingSame || document.createElement('script');
    script.src = sdkUrl;
    script.async = true;
    script.setAttribute('data-square-web-sdk', 'true');
    script.onload = () => {
      if ((window as unknown as SquareWindowGlobal).Square) {
        resolve();
      } else {
        sdkLoadPromise = null;
        reject(new Error('Square Web Payments SDK loaded, but Square.payments was unavailable.'));
      }
    };
    script.onerror = () => {
      sdkLoadPromise = null;
      reject(
        new Error(
          'Unable to load Square secure card fields. Please check your internet connection and retry.'
        )
      );
    };
    if (!existingSame) {
      document.head.appendChild(script);
    }
  });

  return sdkLoadPromise;
}

function normalizeSquareBrand(raw?: string | null): string | null {
  if (!raw) return null;
  const upper = raw.toUpperCase().replace(/[^A-Z0-9_]/g, '');
  if (upper === 'VISA') return 'Visa';
  if (upper === 'MASTERCARD') return 'Mastercard';
  if (upper === 'AMERICAN_EXPRESS' || upper === 'AMEX') return 'American Express';
  if (upper === 'DISCOVER') return 'Discover';
  if (upper === 'DISCOVER_DINERS') return 'Diners Club';
  if (upper === 'JCB') return 'JCB';
  return raw;
}

export const SquareCardForm = forwardRef<SquareCardFormHandle, SquareCardFormProps>(
  ({ config, postalCode, disabled = false, compact = false, onReadyChange }, ref) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const cardRef = useRef<SquareCardInstance | null>(null);
    const [loading, setLoading] = useState(true);
    const [ready, setReady] = useState(false);
    const [initError, setInitError] = useState<string | null>(null);
    const [reloadNonce, setReloadNonce] = useState(0);

    const mountSquareCard = async (cancelledRef: { current: boolean }) => {
      setLoading(true);
      setReady(false);
      setInitError(null);
      onReadyChange?.(false);

      if (!config.configured || !config.applicationId || !config.locationId) {
        setLoading(false);
        setInitError('Square payment credentials are not fully configured yet.');
        return;
      }

      try {
        await loadSquareWebPaymentsSdk(config.sdkUrl);
        if (cancelledRef.current) return;

        const win = window as unknown as SquareWindowGlobal;
        if (!win.Square || !containerRef.current) {
          throw new Error('Square secure card container is not ready.');
        }

        // Destroy any existing instance cleanly before attaching a fresh card input
        if (cardRef.current) {
          try {
            await cardRef.current.destroy();
          } catch {
            // ignore cleanup errors
          }
          cardRef.current = null;
        }
        containerRef.current.replaceChildren();

        const payments = win.Square.payments(config.applicationId, config.locationId);
        const cardOptions: Record<string, unknown> = {
          style: {
            '.input-container': {
              borderColor: '#cbd5e1',
              borderRadius: '10px',
            },
            '.input-container.is-focus': {
              borderColor: '#1d4ed8',
            },
            '.input-container.is-error': {
              borderColor: '#dc2626',
            },
            input: {
              backgroundColor: '#ffffff',
              color: '#0f172a',
              fontSize: compact ? '13px' : '14px',
            },
            'input::placeholder': {
              color: '#94a3b8',
            },
          },
        };
        const cleanZip = (postalCode || '').replace(/[^0-9A-Za-z-]/g, '').slice(0, 10);
        if (cleanZip) {
          cardOptions.postalCode = cleanZip;
        }

        const card = await payments.card(cardOptions);
        if (cancelledRef.current) {
          await card.destroy().catch(() => {});
          return;
        }
        await card.attach(containerRef.current);
        if (cancelledRef.current) {
          await card.destroy().catch(() => {});
          return;
        }
        cardRef.current = card;
        setReady(true);
        onReadyChange?.(true);
      } catch (err) {
        if (!cancelledRef.current) {
          setInitError(
            err instanceof Error
              ? err.message
              : 'Unable to initialize Square secure card entry. Please reload and try again.'
          );
          setReady(false);
          onReadyChange?.(false);
        }
      } finally {
        if (!cancelledRef.current) {
          setLoading(false);
        }
      }
    };

    useEffect(() => {
      const cancelledRef = { current: false };
      void mountSquareCard(cancelledRef);
      return () => {
        cancelledRef.current = true;
        const currentCard = cardRef.current;
        cardRef.current = null;
        if (currentCard) {
          void currentCard.destroy().catch(() => {});
        }
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [config.configured, config.applicationId, config.locationId, config.sdkUrl, reloadNonce]);

    useImperativeHandle(
      ref,
      () => ({
        async tokenize(): Promise<SquareTokenizeResult> {
          if (!cardRef.current || !ready) {
            throw new Error(
              initError ||
                'Secure card input is still loading. Please wait a moment and click Pay again.'
            );
          }
          const result = await cardRef.current.tokenize();
          if (result.status !== 'OK' || !result.token) {
            const firstErr =
              result.errors && result.errors.length > 0
                ? result.errors.map((e) => e.message).filter(Boolean).join(' ')
                : 'Please verify your card number, expiration date, CVV, and ZIP code.';
            throw new Error(firstErr);
          }
          const details = result.details?.card;
          const expMonth =
            details?.expMonth != null
              ? String(details.expMonth).padStart(2, '0').slice(0, 2)
              : null;
          const expYear = details?.expYear != null ? String(details.expYear).slice(-4) : null;
          return {
            sourceId: result.token,
            cardBrand: normalizeSquareBrand(details?.brand || null),
            cardLast4: details?.last4 ? String(details.last4).replace(/\D/g, '').slice(-4) : null,
            expMonth,
            expYear,
          };
        },
        async reset(): Promise<void> {
          setReloadNonce((n) => n + 1);
        },
      }),
      [ready, initError]
    );

    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="inline-flex items-center gap-1.5 font-extrabold text-slate-800">
            <Lock className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
            Direct In-App Debit / Credit Card Payment
          </span>
          <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-700">
            SquareUp Live
          </span>
        </div>

        <div
          className={`rounded-xl border bg-white ${compact ? 'p-2' : 'p-2.5'} ${
            disabled ? 'opacity-60 pointer-events-none' : 'border-slate-300'
          }`}
        >
          {loading && (
            <div className="flex items-center gap-2 py-2.5 px-1 text-xs font-semibold text-slate-500">
              <RefreshCw className="h-3.5 w-3.5 animate-spin text-blue-700" />
              Loading secure Square card fields...
            </div>
          )}
          <div
            ref={containerRef}
            className={loading ? 'h-0 overflow-hidden' : 'min-h-[48px]'}
          />
        </div>

        {initError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[11px] font-bold text-red-800 flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              {initError}
            </span>
            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              className="shrink-0 rounded-md border border-red-300 bg-white px-2 py-0.5 text-[10px] font-extrabold text-red-800 hover:bg-red-100 cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        <p className="text-[10px] font-semibold text-slate-500 leading-relaxed">
          Enter your card number, expiration, CVV, and ZIP directly above. Your payment processes
          immediately inside 24/7 Rides when you click Pay — you will never be redirected to an
          external Square website.
        </p>
      </div>
    );
  }
);

SquareCardForm.displayName = 'SquareCardForm';
