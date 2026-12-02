import React, { useEffect, useImperativeHandle, useMemo, useState } from 'react';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { CardElement, Elements, useElements, useStripe } from '@stripe/react-stripe-js';
import { CreditCard, Lock } from 'lucide-react';

export interface StripeCardFormHandle {
  confirmCardPayment: (
    clientSecret: string,
    billingName?: string,
    billingEmail?: string
  ) => Promise<{
    paymentIntentId: string;
    cardLast4: string | null;
    cardBrand: string | null;
  }>;
  isComplete: () => boolean;
}

interface InnerStripeCardFormProps {
  formRef: React.Ref<StripeCardFormHandle>;
  label?: string;
  helperText?: string;
  disabled?: boolean;
  onValidityChange?: (complete: boolean) => void;
}

const InnerStripeCardForm: React.FC<InnerStripeCardFormProps> = ({
  formRef,
  label = 'Credit or Debit Card (Stripe Connect)',
  helperText = 'Encrypted & tokenized directly by Stripe. 24/7 Rides never sees or stores your full card number.',
  disabled = false,
  onValidityChange,
}) => {
  const stripe = useStripe();
  const elements = useElements();
  const [cardComplete, setCardComplete] = useState(false);
  const [cardError, setCardError] = useState<string | null>(null);

  useImperativeHandle(
    formRef,
    () => ({
      isComplete: () => Boolean(stripe && elements && cardComplete),
      confirmCardPayment: async (clientSecret, billingName, billingEmail) => {
        if (!stripe || !elements) {
          throw new Error('Stripe checkout is still initializing. Please try again.');
        }
        const cardElement = elements.getElement(CardElement);
        if (!cardElement) {
          throw new Error('Card entry field is not ready yet.');
        }
        if (!cardComplete) {
          throw new Error('Please enter your complete card number, expiration, CVC, and ZIP code.');
        }

        const billingDetails: { name?: string; email?: string } = {};
        if (billingName && billingName.trim()) billingDetails.name = billingName.trim();
        if (billingEmail && billingEmail.trim()) billingDetails.email = billingEmail.trim();

        const result = await stripe.confirmCardPayment(clientSecret, {
          payment_method: {
            card: cardElement,
            ...(Object.keys(billingDetails).length > 0 ? { billing_details: billingDetails } : {}),
          },
        });

        if (result.error) {
          const msg = result.error.message || 'Card payment failed. Please check your card details.';
          setCardError(msg);
          throw new Error(msg);
        }

        if (!result.paymentIntent || result.paymentIntent.status !== 'succeeded') {
          throw new Error(
            `Payment status is "${result.paymentIntent?.status || 'incomplete'}". Please complete card verification.`
          );
        }

        setCardError(null);
        return {
          paymentIntentId: result.paymentIntent.id,
          cardLast4: null,
          cardBrand: null,
        };
      },
    }),
    [stripe, elements, cardComplete]
  );

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-700">
          <CreditCard className="h-3.5 w-3.5 text-indigo-700" />
          <span>{label}</span>
        </label>
        <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-800">
          <Lock className="h-3 w-3" />
          PCI Secure
        </span>
      </div>
      <div
        className={`rounded-xl border bg-white px-3 py-2.5 transition-colors ${
          cardError
            ? 'border-red-400 ring-1 ring-red-200'
            : cardComplete
              ? 'border-emerald-500 ring-1 ring-emerald-200'
              : 'border-slate-300 focus-within:border-indigo-600'
        } ${disabled ? 'opacity-60 pointer-events-none' : ''}`}
      >
        <CardElement
          options={{
            hidePostalCode: false,
            disabled,
            style: {
              base: {
                fontSize: '14px',
                color: '#0f172a',
                fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
                '::placeholder': {
                  color: '#94a3b8',
                },
              },
              invalid: {
                color: '#b91c1c',
              },
            },
          }}
          onChange={(ev) => {
            setCardComplete(ev.complete);
            onValidityChange?.(ev.complete);
            setCardError(ev.error ? ev.error.message : null);
          }}
        />
      </div>
      {cardError ? (
        <div className="text-[11px] font-bold text-red-700">{cardError}</div>
      ) : (
        <div className="text-[10px] text-slate-500 leading-relaxed">{helperText}</div>
      )}
    </div>
  );
};

interface StripeCardFormProps {
  publishableKey: string;
  label?: string;
  helperText?: string;
  disabled?: boolean;
  onValidityChange?: (complete: boolean) => void;
}

const stripePromiseCache = new Map<string, Promise<Stripe | null>>();

function getCachedStripe(publishableKey: string): Promise<Stripe | null> {
  let existing = stripePromiseCache.get(publishableKey);
  if (!existing) {
    existing = loadStripe(publishableKey);
    stripePromiseCache.set(publishableKey, existing);
  }
  return existing;
}

export const StripeCardForm = React.forwardRef<StripeCardFormHandle, StripeCardFormProps>(
  ({ publishableKey, label, helperText, disabled, onValidityChange }, ref) => {
    const [mounted, setMounted] = useState(false);
    useEffect(() => {
      setMounted(true);
    }, []);

    const stripePromise = useMemo(
      () => (publishableKey ? getCachedStripe(publishableKey) : null),
      [publishableKey]
    );

    if (!mounted || !stripePromise) {
      return (
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-500">
          Loading Stripe secure card input...
        </div>
      );
    }

    return (
      <Elements stripe={stripePromise}>
        <InnerStripeCardForm
          formRef={ref}
          label={label}
          helperText={helperText}
          disabled={disabled}
          onValidityChange={onValidityChange}
        />
      </Elements>
    );
  }
);

StripeCardForm.displayName = 'StripeCardForm';
