import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { CreditCard, Lock, RefreshCw } from 'lucide-react';

export interface SquareCardFormHandle {
  tokenize: () => Promise<{ token?: string; error?: string }>;
  isReady: () => boolean;
}

interface SquareCardFormProps {
  applicationId: string;
  locationId: string;
  environment: 'sandbox' | 'production';
  label?: string;
  disabled?: boolean;
  applePayAmount?: number | null;
  applePayLabel?: string;
  onApplePayTokenized?: (token: string) => void | Promise<void>;
}

interface SquareTokenResult {
  status: string;
  token?: string;
  errors?: Array<{ message?: string; detail?: string }>;
}

interface SquareCardInstance {
  attach: (selectorOrEl: string | HTMLElement) => Promise<void>;
  tokenize: () => Promise<SquareTokenResult>;
  destroy: () => Promise<void>;
}

interface SquarePaymentRequestInstance {
  update: (options: { total: { amount: string; label: string } }) => void;
}

interface SquareApplePayInstance {
  tokenize: () => Promise<SquareTokenResult>;
  destroy: () => Promise<void>;
}

interface SquarePaymentsInstance {
  card: () => Promise<SquareCardInstance>;
  paymentRequest: (options: {
    countryCode: string;
    currencyCode: string;
    total: { amount: string; label: string };
  }) => SquarePaymentRequestInstance;
  applePay: (paymentRequest: SquarePaymentRequestInstance) => Promise<SquareApplePayInstance>;
}

declare global {
  interface Window {
    Square?: {
      payments: (applicationId: string, locationId: string) => SquarePaymentsInstance;
    };
  }
}

function loadSquareSdk(environment: 'sandbox' | 'production'): Promise<void> {
  const scriptSrc =
    environment === 'production'
      ? 'https://web.squarecdn.com/v1/square.js'
      : 'https://sandbox.web.squarecdn.com/v1/square.js';

  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-square-sdk="1"]');
    if (existing) {
      if (existing.dataset.squareEnv === environment && window.Square) {
        resolve();
        return;
      }
      if (existing.dataset.squareEnv === environment) {
        existing.addEventListener('load', () => resolve(), { once: true });
        existing.addEventListener(
          'error',
          () => reject(new Error('Failed to load Square Web Payments SDK.')),
          { once: true }
        );
        return;
      }
      existing.remove();
      delete window.Square;
    }

    const script = document.createElement('script');
    script.src = scriptSrc;
    script.async = true;
    script.dataset.squareSdk = '1';
    script.dataset.squareEnv = environment;
    script.onload = () => {
      if (window.Square) {
        resolve();
      } else {
        reject(new Error('Square Web Payments SDK loaded but did not initialize.'));
      }
    };
    script.onerror = () => reject(new Error('Unable to load Square Web Payments SDK.'));
    document.head.appendChild(script);
  });
}

export const SquareCardForm = forwardRef<SquareCardFormHandle, SquareCardFormProps>(
  (
    {
      applicationId,
      locationId,
      environment,
      label,
      disabled,
      applePayAmount,
      applePayLabel = '24/7 Rides',
      onApplePayTokenized,
    },
    ref
  ) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const cardRef = useRef<SquareCardInstance | null>(null);
    const applePayRef = useRef<SquareApplePayInstance | null>(null);
    const paymentRequestRef = useRef<SquarePaymentRequestInstance | null>(null);
    const onApplePayTokenizedRef = useRef(onApplePayTokenized);
    onApplePayTokenizedRef.current = onApplePayTokenized;

    const [ready, setReady] = useState(false);
    const [applePayReady, setApplePayReady] = useState(false);
    const [applePayBusy, setApplePayBusy] = useState(false);
    const [applePayError, setApplePayError] = useState<string | null>(null);
    const [initError, setInitError] = useState<string | null>(null);

    const hasApplePayCallback = Boolean(onApplePayTokenized);
    const normalizedApplePayAmount =
      typeof applePayAmount === 'number' && Number.isFinite(applePayAmount) && applePayAmount > 0
        ? applePayAmount.toFixed(2)
        : null;

    useEffect(() => {
      let cancelled = false;
      setReady(false);
      setApplePayReady(false);
      setApplePayError(null);
      setInitError(null);

      const mountSquare = async () => {
        try {
          await loadSquareSdk(environment);
          if (cancelled || !containerRef.current || !window.Square) return;

          if (cardRef.current) {
            try {
              await cardRef.current.destroy();
            } catch {
              // ignore cleanup errors
            }
            cardRef.current = null;
          }
          if (applePayRef.current) {
            try {
              await applePayRef.current.destroy();
            } catch {
              // ignore cleanup errors
            }
            applePayRef.current = null;
            paymentRequestRef.current = null;
          }

          containerRef.current.innerHTML = '';
          const payments = window.Square.payments(applicationId, locationId);
          const card = await payments.card();
          if (cancelled) {
            try {
              await card.destroy();
            } catch {
              // ignore
            }
            return;
          }
          await card.attach(containerRef.current);
          cardRef.current = card;
          setReady(true);

          // Initialize Apple Pay when supported by the browser/device (iOS Safari / macOS Safari on verified HTTPS domain)
          if (hasApplePayCallback && typeof payments.applePay === 'function') {
            try {
              const paymentRequest = payments.paymentRequest({
                countryCode: 'US',
                currencyCode: 'USD',
                total: {
                  amount: normalizedApplePayAmount || '10.00',
                  label: applePayLabel,
                },
              });
              const applePay = await payments.applePay(paymentRequest);
              if (cancelled) {
                try {
                  await applePay.destroy();
                } catch {
                  // ignore
                }
                return;
              }
              paymentRequestRef.current = paymentRequest;
              applePayRef.current = applePay;
              setApplePayReady(true);
            } catch {
              // Apple Pay unavailable on this browser/device — keep standard Square card form active
              setApplePayReady(false);
            }
          }
        } catch (err) {
          if (!cancelled) {
            setInitError(
              err instanceof Error
                ? err.message
                : 'Unable to load Square card form. Check Square credentials.'
            );
          }
        }
      };

      void mountSquare();

      return () => {
        cancelled = true;
        const currentCard = cardRef.current;
        cardRef.current = null;
        if (currentCard) {
          void currentCard.destroy().catch(() => undefined);
        }
        const currentApplePay = applePayRef.current;
        applePayRef.current = null;
        paymentRequestRef.current = null;
        if (currentApplePay) {
          void currentApplePay.destroy().catch(() => undefined);
        }
      };
    }, [applicationId, locationId, environment, hasApplePayCallback]);

    useEffect(() => {
      if (paymentRequestRef.current && normalizedApplePayAmount) {
        try {
          paymentRequestRef.current.update({
            total: {
              amount: normalizedApplePayAmount,
              label: applePayLabel,
            },
          });
        } catch {
          // Ignore update errors if payment sheet is not active
        }
      }
    }, [normalizedApplePayAmount, applePayLabel]);

    const handleApplePayClick = () => {
      const applePay = applePayRef.current;
      if (!applePay || !applePayReady || !normalizedApplePayAmount || disabled || applePayBusy) {
        return;
      }
      setApplePayError(null);
      setApplePayBusy(true);
      // Must call applePay.tokenize() synchronously inside click handler to satisfy Apple Pay user gesture rule
      applePay
        .tokenize()
        .then(async (result) => {
          if (result.status === 'OK' && result.token) {
            await onApplePayTokenizedRef.current?.(result.token);
          } else {
            const firstErr = result.errors?.[0];
            setApplePayError(
              firstErr?.message || firstErr?.detail || 'Apple Pay authorization was cancelled.'
            );
          }
        })
        .catch((err) => {
          setApplePayError(
            err instanceof Error ? err.message : 'Unable to authorize Apple Pay payment.'
          );
        })
        .finally(() => {
          setApplePayBusy(false);
        });
    };

    useImperativeHandle(
      ref,
      () => ({
        isReady: () => ready && Boolean(cardRef.current),
        tokenize: async () => {
          if (!cardRef.current || !ready) {
            return { error: 'Square card form is still loading. Please wait a moment.' };
          }
          try {
            const result = await cardRef.current.tokenize();
            if (result.status === 'OK' && result.token) {
              return { token: result.token };
            }
            const firstErr = result.errors?.[0];
            return {
              error:
                firstErr?.message ||
                firstErr?.detail ||
                'Please check your card number, expiration, CVV, and ZIP code.',
            };
          } catch (err) {
            return {
              error: err instanceof Error ? err.message : 'Unable to tokenize card with Square.',
            };
          }
        },
      }),
      [ready]
    );

    return (
      <div className="space-y-2">
        {applePayReady && normalizedApplePayAmount && hasApplePayCallback && (
          <div className="space-y-1.5">
            <button
              type="button"
              disabled={disabled || applePayBusy}
              onClick={handleApplePayClick}
              aria-label={`Pay $${normalizedApplePayAmount} with Apple Pay`}
              className="flex h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-black px-4 text-sm font-bold text-white transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              <span>{applePayBusy ? 'Authorizing Apple Pay...' : `Pay with Apple Pay · $${normalizedApplePayAmount}`}</span>
            </button>
            {applePayError && (
              <div className="text-[11px] font-semibold text-red-700">{applePayError}</div>
            )}
            <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wide text-slate-400">
              <div className="h-px flex-1 bg-slate-200" />
              <span>Or pay by Debit / Credit Card</span>
              <div className="h-px flex-1 bg-slate-200" />
            </div>
          </div>
        )}

        <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
          <span className="inline-flex items-center gap-1.5">
            <CreditCard className="h-3.5 w-3.5 text-slate-900" />
            {label || 'Credit / Debit Card (Secured by Square)'}
          </span>
          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700">
            <Lock className="h-3 w-3" />
            {environment === 'production' ? 'Square Live' : 'Square Sandbox'}
          </span>
        </div>

        <div
          className={`rounded-xl border border-slate-300 bg-white px-3 py-2.5 transition-colors focus-within:border-blue-600 focus-within:ring-2 focus-within:ring-blue-100 ${
            disabled ? 'opacity-60 pointer-events-none' : ''
          }`}
        >
          {!ready && !initError && (
            <div className="flex items-center gap-2 py-2 text-xs text-slate-500">
              <RefreshCw className="h-3.5 w-3.5 animate-spin text-blue-600" />
              Loading Square secure card entry...
            </div>
          )}
          <div ref={containerRef} className={ready ? 'min-h-[44px]' : 'min-h-[1px]'} />
        </div>

        {initError && <div className="text-[11px] font-semibold text-red-700">{initError}</div>}
      </div>
    );
  }
);

SquareCardForm.displayName = 'SquareCardForm';
